#!/usr/bin/env python3
"""
Hevy Workout Analyzer & Dashboard
Local web server (no cloud sync). Your data never leaves your machine.
Includes Routine, Muscle Group, Fractional Sets & Period Comparison
No external pip dependencies required.
"""

import os
import sys
import csv
import json
import math
import re
import tempfile
import threading
import webbrowser
import time
from datetime import datetime
from http.server import HTTPServer, SimpleHTTPRequestHandler
import urllib.parse
import urllib.request
import unicodedata

# Support PyInstaller frozen bundle and standard python
if getattr(sys, "frozen", False):
    STATIC_DIR = os.path.join(sys._MEIPASS, "static")
    EXE_DIR = os.path.dirname(os.path.abspath(sys.executable))
else:
    EXE_DIR = os.path.dirname(os.path.abspath(__file__))
    STATIC_DIR = os.path.join(EXE_DIR, "static")

DATA_DIR = os.path.join(EXE_DIR, "data")
os.makedirs(DATA_DIR, exist_ok=True)

CSV_PATH = os.path.join(DATA_DIR, "hevy_workouts.csv")
MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB

def _find_downloads_csv():
    """Fallback: a hevy_workouts.csv in the user's Downloads folder."""
    for folder in ("Downloads", "Descargas"):
        candidate = os.path.join(os.path.expanduser("~"), folder, "hevy_workouts.csv")
        if os.path.exists(candidate):
            return candidate
    return os.path.join(os.path.expanduser("~"), "Downloads", "hevy_workouts.csv")

DOWNLOADS_CSV = _find_downloads_csv()

SPANISH_MONTHS = {
    "ene": 1, "feb": 2, "mar": 3, "abr": 4, "may": 5, "jun": 6,
    "jul": 7, "ago": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dic": 12,
    "jan": 1, "apr": 4, "aug": 8, "dec": 12
}

def load_exercise_catalog():
    # A script asset allows the static dashboard to load the same data via file://.
    with open(os.path.join(STATIC_DIR, "exercise-catalog.js"), encoding="utf-8") as source:
        script = source.read().strip()
    prefix = "window.HevyExerciseCatalog = "
    if not script.startswith(prefix) or not script.endswith(";"):
        raise ValueError("Formato del catálogo de Hevy inválido")
    return json.loads(script[len(prefix):-1])


def normalize_exercise_title(title):
    title = unicodedata.normalize("NFKC", title).lower()
    return " ".join(re.sub(r"[‐-―−]", "-", title).split())


CATALOG = load_exercise_catalog()
MUSCLE_ROLLUP_MAP = {label: rollup for label, rollup in CATALOG["groups"].values()}
ORDERED_MUSCLE_GROUPS = list(MUSCLE_ROLLUP_MAP)
EXERCISE_MUSCLE_MAP = {}
EXERCISE_SECONDARY_MUSCLES = {}

templates = CATALOG["legacy"] | CATALOG["templates"]
for alias, title in CATALOG["aliases"].items():
    if alias not in CATALOG["templates"]:
        templates[alias] = templates[title]
for title, (primary, *secondary) in templates.items():
    EXERCISE_MUSCLE_MAP[title] = CATALOG["groups"][primary][0]
    EXERCISE_SECONDARY_MUSCLES[title] = [(CATALOG["groups"][group][0], 0.5) for group in secondary]

EXERCISE_TITLES = {normalize_exercise_title(title): title for title in EXERCISE_MUSCLE_MAP}


def localized_key(text):
    normalized = unicodedata.normalize("NFD", normalize_exercise_title(text))
    return "".join(char for char in normalized if not unicodedata.category(char).startswith("M"))


LOCALIZED_EXERCISES = {localized_key(name): title for name, title in CATALOG["spanishAliases"].items()}


def canonical_exercise_title(title):
    if normalize_exercise_title(title) in EXERCISE_TITLES:
        return title
    return LOCALIZED_EXERCISES.get(localized_key(title), title)


def canonical_csv_column(name):
    key = localized_key(name)
    return CATALOG["csvColumnAliases"].get(key.replace("_", " "), key)


def exercise_muscles(title):
    match = EXERCISE_TITLES.get(normalize_exercise_title(title))
    return EXERCISE_MUSCLE_MAP.get(match, "Otro"), EXERCISE_SECONDARY_MUSCLES.get(match, [])


ORDERED_ROUTINES = [
    "Push (Empuje)",
    "Pull (Tirón)",
    "Legs (Pierna)",
    "Espalda y Pecho",
    "Hombro y Brazos",
    "Torso",
    "Full Body",
    "Brazos",
    "Core / Abdomen",
    "General / Otro",
]

DEFAULT_BODYWEIGHT_KG = 75.0

# Mechanical / biomechanical conversion table:
# (bw_ratio, bilateral_mult, mech_factor, is_assisted, profile)
# Effective equivalent load (kg eq.) = (weight_kg + bw_ratio * BW) * bilateral_mult * mech_factor
# (For assisted machines: max(0, bw_ratio * BW - weight_kg) * bilateral_mult * mech_factor)
EXERCISE_BIOMECHANICS_OVERRIDES = {
    # Pierna: Prensa vs Hacka vs Sentadilla vs Máquinas
    "Leg Press (Machine)": (0.0, 1, 0.50, False, "Prensa 45°"),
    "Leg Press Horizontal (Machine)": (0.0, 1, 0.90, False, "Prensa Horiz."),
    "Single Leg Press (Machine)": (0.0, 2, 0.50, False, "Prensa 1 Pierna"),
    "Hack Squat (Machine)": (0.85, 1, 0.85, False, "Hacka"),
    "Pendulum Squat (Machine)": (0.75, 1, 0.85, False, "Péndulo"),
    "Belt Squat (Machine)": (0.65, 1, 0.90, False, "Sentadilla Cinturón"),
    "Squat (Barbell)": (0.75, 1, 1.00, False, "Sentadilla Libre"),
    "Front Squat": (0.75, 1, 1.00, False, "Sentadilla Frontal"),
    "Overhead Squat": (0.75, 1, 1.00, False, "Sentadilla Overhead"),
    "Box Squat (Barbell)": (0.75, 1, 1.00, False, "Sentadilla Cajón"),
    "Pause Squat (Barbell)": (0.75, 1, 1.00, False, "Sentadilla Pausa"),
    "Squat (Smith Machine)": (0.75, 1, 0.88, False, "Multipower + PC"),
    "Goblet Squat": (0.75, 1, 1.00, False, "Peso Libre + PC"),
    "Squat (Dumbbell)": (0.75, 2, 1.00, False, "Mancuernas + PC"),
    "Squat (Bodyweight)": (0.75, 1, 1.00, False, "Peso Corporal"),
    "Jump Squat": (0.75, 1, 1.00, False, "Peso Corporal"),
    "Leg Extension (Machine)": (0.0, 1, 0.75, False, "Máquina Pierna"),
    "Seated Leg Curl (Machine)": (0.0, 1, 0.75, False, "Máquina Pierna"),
    "Lying Leg Curl (Machine)": (0.0, 1, 0.75, False, "Máquina Pierna"),
    "Hip Thrust (Machine)": (0.0, 1, 0.75, False, "Máquina Glúteo"),
    "Hip Thrust (Barbell)": (0.0, 1, 0.85, False, "Empuje Cadera"),
    "Hip Adduction (Machine)": (0.0, 1, 0.45, False, "Máquina Aductor"),
    "Hip Abduction (Machine)": (0.0, 1, 0.45, False, "Máquina Abductor"),
    "Calf Extension (Machine)": (0.0, 1, 0.55, False, "Prensa Gemelo"),
    "Calf Press (Machine)": (0.0, 1, 0.55, False, "Prensa Gemelo"),
    "Standing Calf Raise (Smith)": (0.75, 1, 0.85, False, "Multipower + PC"),
    "Seated Calf Raise": (0.0, 1, 0.75, False, "Máquina Gemelo"),

    # Hombro: Elevaciones laterales Polea vs Máquina vs Mancuerna
    "Lateral Raise (Cable)": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Lateral Raise (Machine)": (0.0, 1, 0.40, False, "Máquina Hombro"),
    "Lateral Raise (Dumbbell)": (0.0, 2, 1.00, False, "Mancuernas ×2"),
    "Lateral Raise (Band)": (0.0, 2, 0.80, False, "Banda Unil."),
    "Rear Delt Reverse Fly (Machine)": (0.0, 1, 0.55, False, "Máquina Hombro"),
    "Reverse Fly Single Arm (Cable)": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Face Pull": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Seated Shoulder Press (Machine)": (0.0, 1, 0.80, False, "Máquina Hombro"),

    # Pecho & Espalda & Brazos (Poleas vs Máquinas vs Mancuernas)
    "Butterfly (Pec Deck)": (0.0, 1, 0.55, False, "Máquina Pec Deck"),
    "Chest Press (Machine)": (0.0, 1, 0.80, False, "Máquina Palanca"),
    "Incline Chest Press (Machine)": (0.0, 1, 0.80, False, "Máquina Palanca"),
    "Iso-Lateral Chest Press (Machine)": (0.0, 1, 0.80, False, "Máquina Palanca"),
    "Cable Fly Crossovers": (0.0, 2, 0.50, False, "Polea 2:1 Dual"),
    "Low Cable Fly Crossovers": (0.0, 2, 0.50, False, "Polea 2:1 Dual"),
    "Seated Chest Flys (Cable)": (0.0, 2, 0.50, False, "Polea 2:1 Dual"),
    "Single Arm Cable Crossover": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Pullover (Dumbbell)": (0.0, 1, 1.00, False, "Mancuerna Única"),
    "Lat Pulldown (Cable)": (0.0, 1, 1.00, False, "Polea 1:1 Bilat."),
    "Lat Pulldown - Close Grip (Cable)": (0.0, 1, 1.00, False, "Polea 1:1 Bilat."),
    "Lat Pulldown (Machine)": (0.0, 1, 0.85, False, "Máquina Palanca"),
    "Seated Cable Row - Bar Grip": (0.0, 1, 1.00, False, "Polea 1:1 Remo"),
    "Seated Cable Row - Bar Wide Grip": (0.0, 1, 1.00, False, "Polea 1:1 Remo"),
    "Seated Cable Row - V Grip (Cable)": (0.0, 1, 1.00, False, "Polea 1:1 Remo"),
    "Seated Row (Machine)": (0.0, 1, 0.80, False, "Máquina Palanca"),
    "Iso-Lateral Row (Machine)": (0.0, 1, 0.70, False, "Máquina Palanca"),
    "Iso-Lateral High Row (Machine)": (0.0, 1, 0.70, False, "Máquina Palanca"),
    "Iso-Lateral Low Row": (0.0, 1, 0.70, False, "Máquina Palanca"),
    "Single Arm Cable Row": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Rope Straight Arm Pulldown": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Straight Arm Lat Pulldown (Cable)": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Preacher Curl (Machine)": (0.0, 1, 0.70, False, "Máquina Bíceps"),
    "Bayesian": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Curl Martillo Cable Unilateral": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Bicep Curl (Cable)": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Hammer Curl (Cable)": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Triceps Extension (Cable)": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Overhead Triceps Extension (Cable)": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Triceps Pushdown": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Triceps Pressdown": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Triceps Rope Pushdown": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Single Arm Triceps Pushdown (Cable)": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Triceps Kickback (Cable)": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Tríceps Bastardo": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Tríceps Bastardo Alto Barra": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Tríceps Lonamico": (0.0, 2, 0.50, False, "Polea 2:1 Unil."),
    "Tríceps En Abdominales": (0.0, 1, 0.50, False, "Polea 2:1 Bilat."),
    "Triceps Extension (Machine)": (0.0, 1, 0.75, False, "Máquina Tríceps"),
    "Behind the Back Wrist Curl (Barbell)": (0.0, 1, 1.00, False, "Peso Libre"),

    # Abdomen / Calistenia
    "Crunch (Machine)": (0.0, 1, 0.70, False, "Máquina Abdomen"),
    "Dragonfly": (0.65, 1, 1.00, False, "Peso Corporal"),
    "Decline Crunch": (0.40, 1, 1.00, False, "Peso Corporal"),
    "Decline Crunch (Weighted)": (0.40, 1, 1.00, False, "PC + Lastre"),
    "Crunch (Weighted)": (0.35, 1, 1.00, False, "PC + Lastre"),
}

def infer_biomechanics(exercise_title):
    if exercise_title in EXERCISE_BIOMECHANICS_OVERRIDES:
        bw_r, bilat, mech, assisted, prof = EXERCISE_BIOMECHANICS_OVERRIDES[exercise_title]
        return {"bw_ratio": bw_r, "bilateral": bilat, "mech_factor": mech, "is_assisted": assisted, "profile": prof}

    tl = exercise_title.lower()
    is_unil = any(k in tl for k in ["single arm", "one arm", "single leg", "unilateral", "concentration curl"])

    if "(assisted)" in tl:
        return {"bw_ratio": 1.0, "bilateral": 1, "mech_factor": 1.0, "is_assisted": True, "profile": "Asistida (PC - Asist.)"}
    if any(k in tl for k in ["pull up", "chin up", "chest dip", "triceps dip", "muscle up"]) or tl == "dips":
        return {"bw_ratio": 1.0, "bilateral": 1, "mech_factor": 1.0, "is_assisted": False, "profile": "Peso Corporal 100%"}
    if "push up" in tl:
        bw_r = 0.45 if "incline" in tl else (0.75 if "decline" in tl else 0.65)
        return {"bw_ratio": bw_r, "bilateral": 1, "mech_factor": 1.0, "is_assisted": False, "profile": "Peso Corporal"}
    if any(k in tl for k in ["bulgarian", "split squat", "lunge", "step up"]):
        bilat = 2 if "(dumbbell)" in tl or "(kettlebell)" in tl else 1
        return {"bw_ratio": 0.70, "bilateral": bilat, "mech_factor": 1.0, "is_assisted": False, "profile": "Unil. + Peso Corp."}
    if "squat" in tl and "(machine)" in tl:
        return {"bw_ratio": 0.70, "bilateral": 1, "mech_factor": 0.85, "is_assisted": False, "profile": "Máquina Sentadilla"}
    if "(smith machine)" in tl:
        bw_r = 0.75 if any(k in tl for k in ["squat", "lunge", "calf"]) else 0.0
        return {"bw_ratio": bw_r, "bilateral": 1, "mech_factor": 0.85, "is_assisted": False, "profile": "Multipower"}
    if "(dumbbell)" in tl or "(kettlebell)" in tl:
        two_hand_single = any(k in tl for k in ["pullover", "goblet", "shrug"])
        bilat = 1 if two_hand_single else 2
        return {"bw_ratio": 0.0, "bilateral": bilat, "mech_factor": 1.0, "is_assisted": False, "profile": "Mancuerna ×1" if two_hand_single else "Mancuernas ×2"}
    if "(cable)" in tl:
        bilat = 2 if (is_unil or "crossover" in tl or "fly" in tl) else 1
        return {"bw_ratio": 0.0, "bilateral": bilat, "mech_factor": 0.50, "is_assisted": False, "profile": "Polea 2:1"}
    if "(machine)" in tl:
        bilat = 2 if is_unil else 1
        return {"bw_ratio": 0.0, "bilateral": bilat, "mech_factor": 0.75, "is_assisted": False, "profile": "Máquina Palanca"}
    if any(k in tl for k in ["crunch", "leg raise", "knee raise", "sit up", "plank", "ab wheel", "russian twist", "v-up", "side bend"]):
        bw_r = 0.50 if any(k in tl for k in ["hanging", "leg raise"]) else 0.35
        return {"bw_ratio": bw_r, "bilateral": 1, "mech_factor": 1.0, "is_assisted": False, "profile": "Abdomen PC"}
    if "back extension" in tl or "hyperextension" in tl:
        return {"bw_ratio": 0.45, "bilateral": 1, "mech_factor": 1.0, "is_assisted": False, "profile": "PC + Lastre"}
    if "(barbell)" in tl or "(ez bar)" in tl or "(trap bar)" in tl:
        return {"bw_ratio": 0.0, "bilateral": 1, "mech_factor": 1.0, "is_assisted": False, "profile": "Peso Libre Barra"}
    return {"bw_ratio": 0.0, "bilateral": 2 if is_unil else 1, "mech_factor": 1.0, "is_assisted": False, "profile": "Estándar"}

def calc_balanced_weight(weight_kg, reps, muscle_group, bio, bw_kg=DEFAULT_BODYWEIGHT_KG):
    if reps <= 0 or muscle_group == "Cardio":
        return 0.0
    bw_ratio = float(bio.get("bw_ratio", 0.0) or 0.0)
    bilateral = float(bio.get("bilateral", 1.0) or 1.0)
    mech = float(bio.get("mech_factor", 1.0) or 1.0)
    is_assisted = bool(bio.get("is_assisted", False))
    if is_assisted:
        base = max(0.0, (bw_ratio * bw_kg) - weight_kg)
    elif bw_ratio == 0.0 and weight_kg <= 0.0:
        return 0.0
    else:
        base = weight_kg + (bw_ratio * bw_kg)
    return round(base * bilateral * mech, 1)

EXERCISE_BALANCE_MAP = {ex: infer_biomechanics(ex) for ex in EXERCISE_MUSCLE_MAP}

CACHE = {
    "sessions": [],
    "exercises": [],
    "exercise_muscle_map": EXERCISE_MUSCLE_MAP,
    "exercise_secondary_map": EXERCISE_SECONDARY_MUSCLES,
    "exercise_balance_map": EXERCISE_BALANCE_MAP,
    "muscle_groups": ORDERED_MUSCLE_GROUPS,
    "muscle_rollup_map": MUSCLE_ROLLUP_MAP,
    "routine_categories": ORDERED_ROUTINES,
    "min_date": None,
    "max_date": None,
    "total_rows": 0,
    "source_info": "Ninguno"
}

def parse_hevy_date(date_str):
    if not date_str:
        return None
    cleaned = date_str.strip().lower()
    m = re.match(r"(\d+)\s+(?:de\s+)?([a-z]+)\.?(?:\s+de)?\s+(\d{4})(?:,?\s+(\d{1,2}):(\d{2}))?", cleaned)
    if not m:
        return None
    day, mon_str, year, hr, mn = m.groups()
    mon_key = mon_str[:4] if mon_str[:4] in SPANISH_MONTHS else mon_str[:3]
    month = SPANISH_MONTHS.get(mon_key)
    if month is None:
        return None
    hr = int(hr) if hr else 0
    mn = int(mn) if mn else 0
    try:
        return datetime(int(year), month, int(day), hr, mn)
    except Exception:
        return None

def calc_1rm(weight, reps):
    if weight <= 0 or reps <= 0:
        return 0.0
    if reps == 1:
        return round(float(weight), 1)
    return round(float(weight) * (1.0 + float(reps) / 30.0), 1)

ROUTINE_TITLE_PATTERNS = [
    ("Full Body", re.compile(r"\bfull\s*body\b|\bfullbody\b|cuerpo\s+completo|todo\s+el\s+cuerpo")),
    ("Espalda y Pecho", re.compile(r"espalda\s*(?:y|&|/|\+|con)\s*pecho|pecho\s*(?:y|&|/|\+|con)\s*espalda|pechalda|espalcho|back\s*(?:and|&|/|\+)\s*chest|chest\s*(?:and|&|/|\+)\s*back")),
    ("Hombro y Brazos", re.compile(r"hombros?\s*(?:y|&|/|\+|con)\s*brazos?|brazos?\s*(?:y|&|/|\+|con)\s*hombros?|shoulders?\s*(?:and|&|/|\+)\s*arms?|arms?\s*(?:and|&|/|\+)\s*shoulders?")),
    ("Legs (Pierna)", re.compile(r"\blegs?\b|\bpiernas?\b|\bpatas?\b|\bcuadris?\b|\blower\b|tren\s+inferior|\bgl[uú]teos?\b|\bfemoral|\bisquios?")),
    ("Torso", re.compile(r"\btorso\b|\bupper\b|tren\s+superior")),
    ("Push (Empuje)", re.compile(r"\bpush\b|\bempuje\b")),
    ("Pull (Tirón)", re.compile(r"\bpull\b|\btir[oó]n\b")),
    ("Brazos", re.compile(r"\bbrazos?\b|\barms?\b|\bb[ií]ceps\b|\btr[ií]ceps\b")),
    ("Core / Abdomen", re.compile(r"\babdomen\b|\babs\b|\bcore\b|abdominal")),
]

def detect_routine_category(title, sets):
    t = title.lower()
    for category, pattern in ROUTINE_TITLE_PATTERNS:
        if pattern.search(t):
            return category

    vol_by_muscle = {}
    sets_by_muscle = {}
    for s in sets:
        m = MUSCLE_ROLLUP_MAP.get(s["muscle_group"], s["muscle_group"])
        vol_by_muscle[m] = vol_by_muscle.get(m, 0.0) + s["volume_kg"]
        sets_by_muscle[m] = sets_by_muscle.get(m, 0) + 1

    vol_pecho = vol_by_muscle.get("Pecho", 0.0)
    vol_espalda = vol_by_muscle.get("Espalda", 0.0)
    vol_hombro = vol_by_muscle.get("Hombro", 0.0)
    vol_biceps = vol_by_muscle.get("Bíceps", 0.0)
    vol_triceps = vol_by_muscle.get("Tríceps", 0.0)
    vol_legs = vol_by_muscle.get("Pierna", 0.0)
    vol_abdomen = vol_by_muscle.get("Abdomen", 0.0)

    vol_arms = vol_biceps + vol_triceps
    vol_push = vol_pecho + vol_hombro + vol_triceps
    vol_pull = vol_espalda + vol_biceps
    vol_upper = vol_pecho + vol_espalda + vol_hombro + vol_arms
    total = vol_upper + vol_legs

    sets_pecho = sets_by_muscle.get("Pecho", 0)
    sets_espalda = sets_by_muscle.get("Espalda", 0)
    sets_hombro = sets_by_muscle.get("Hombro", 0)
    sets_arms = sets_by_muscle.get("Bíceps", 0) + sets_by_muscle.get("Tríceps", 0)
    sets_legs = sets_by_muscle.get("Pierna", 0)
    sets_upper = sets_pecho + sets_espalda + sets_hombro + sets_arms
    total_sets = sets_upper + sets_legs

    if total == 0:
        if vol_abdomen > 0 or sets_by_muscle.get("Abdomen", 0) > 0:
            return "Core / Abdomen"
        return "General / Otro"

    # Full Body: substantial lower body + upper body with chest/back work
    if (
        total_sets > 0
        and sets_legs >= 2
        and (sets_pecho >= 2 or sets_espalda >= 2)
        and (sets_legs / total_sets >= 0.20)
        and (sets_upper / total_sets >= 0.40)
    ):
        return "Full Body"

    # Espalda y Pecho (Arnold split / antagonist upper)
    if (
        sets_pecho >= 2
        and sets_espalda >= 2
        and sets_upper > 0
        and ((sets_pecho + sets_espalda) / sets_upper >= 0.40)
        and (vol_pecho + vol_espalda > 0)
        and (vol_pecho / (vol_pecho + vol_espalda) >= 0.25)
        and (vol_espalda / (vol_pecho + vol_espalda) >= 0.25)
    ):
        return "Espalda y Pecho"

    # Hombro y Brazos (Arnold split)
    if sets_hombro >= 2 and sets_arms >= 2 and sets_pecho <= 1 and sets_espalda <= 1 and sets_legs <= 2:
        return "Hombro y Brazos"

    # Solo Brazos
    if vol_arms / total >= 0.65 and sets_pecho <= 1 and sets_espalda <= 1:
        return "Brazos"

    if vol_legs / total > 0.45:
        return "Legs (Pierna)"
    if vol_push / total > 0.55:
        return "Push (Empuje)"
    if vol_pull / total > 0.55:
        return "Pull (Tirón)"
    if (vol_push / total > 0.30) and (vol_pull / total > 0.30):
        return "Torso"
    return "General / Otro"

def load_and_parse_csv(filepath):
    if not os.path.exists(filepath):
        if os.path.exists(DOWNLOADS_CSV):
            filepath = DOWNLOADS_CSV
        else:
            return False, f"Archivo no encontrado en {filepath}"

    CACHE.update(parse_workout_csv(filepath))
    return True, "Datos cargados correctamente"


def parse_workout_csv(filepath, *, validate_export=False):
    workouts_map = {}
    total_rows = 0

    encoding_errors = "strict" if validate_export else "replace"
    with open(filepath, mode="r", encoding="utf-8-sig", errors=encoding_errors, newline="") as f:
        delimiter = ";" if ";" in f.readline() else ","
        f.seek(0)
        reader = csv.DictReader(f, delimiter=delimiter, strict=validate_export)
        reader.fieldnames = [canonical_csv_column(name) for name in reader.fieldnames or []]
        required_columns = {"start_time", "exercise_title"}
        if validate_export and not required_columns.issubset(reader.fieldnames or []):
            raise ValueError("faltan columnas de la exportación de Hevy")
        for row in reader:
            total_rows += 1
            start_str = (row.get("start_time") or "").strip()
            title = (row.get("title") or "Entrenamiento").strip()
            raw_exercise = row.get("exercise_title")
            ex_title = (raw_exercise or "Sin ejercicio").strip()
            if validate_export and (
                not start_str or not raw_exercise or not ex_title
                or None in row or None in row.values()
            ):
                raise ValueError(f"fila {reader.line_num} incompleta o con columnas de sobra")
            ex_title = canonical_exercise_title(ex_title)
            if not start_str:
                continue

            session_key = (start_str, title)
            if session_key not in workouts_map:
                dt = parse_hevy_date(start_str)
                if validate_export and dt is None:
                    raise ValueError(f"fecha de inicio inválida en la fila {reader.line_num}")
                end_str = (row.get("end_time") or "").strip()
                end_dt = parse_hevy_date(end_str)
                
                duration_min = 0
                if dt and end_dt and end_dt >= dt:
                    duration_min = int((end_dt - dt).total_seconds() / 60)

                workouts_map[session_key] = {
                    "id": f"sess_{len(workouts_map)}",
                    "title": title,
                    "start_time_str": start_str,
                    "end_time_str": end_str,
                    "date_iso": dt.strftime("%Y-%m-%d %H:%M") if dt else start_str,
                    "date_day": dt.strftime("%Y-%m-%d") if dt else "",
                    "timestamp": dt.timestamp() if dt else 0,
                    "duration_min": duration_min,
                    "description": (row.get("description") or "").strip(),
                    "sets": []
                }

            try:
                w_kg = float((row.get("weight_kg") or "0").replace(",", "."))
            except ValueError:
                if validate_export:
                    raise ValueError(f"peso inválido en la fila {reader.line_num}") from None
                w_kg = 0.0
            if validate_export and not math.isfinite(w_kg):
                raise ValueError(f"peso inválido en la fila {reader.line_num}")

            try:
                reps = int(float((row.get("reps") or "0").replace(",", ".")))
            except (ValueError, OverflowError):
                if validate_export:
                    raise ValueError(f"repeticiones inválidas en la fila {reader.line_num}") from None
                reps = 0

            set_type = (row.get("set_type") or "normal").strip().lower()
            ex_notes = (row.get("exercise_notes") or "").strip()
            rpe = (row.get("rpe") or "").strip()

            orm = calc_1rm(w_kg, reps)
            set_vol = round(w_kg * reps, 1)
            muscle, secondary = exercise_muscles(ex_title)

            set_obj = {
                "set_index": int(row.get("set_index") or len(workouts_map[session_key]["sets"])),
                "exercise_title": ex_title,
                "muscle_group": muscle,
                "secondary_muscles": secondary,
                "set_type": set_type,
                "weight_kg": w_kg,
                "reps": reps,
                "volume_kg": set_vol,
                "estimated_1rm": orm,
                "rpe": rpe,
                "exercise_notes": ex_notes,
                "is_pr": False
            }
            workouts_map[session_key]["sets"].append(set_obj)

    if validate_export and not workouts_map:
        raise ValueError("la exportación está vacía")

    sorted_sessions = sorted(workouts_map.values(), key=lambda w: w["timestamp"])

    exercise_history_max = {}
    all_exercises = set()

    for sess in sorted_sessions:
        total_vol = 0.0
        max_weight = 0.0
        ex_volumes = {}
        ex_max_orm = {}
        ex_max_weight = {}
        muscle_volumes = {}
        muscle_max_orm = {}
        muscle_max_weight = {}
        muscle_sets_direct = {}
        muscle_sets_fractional = {}
        sess_prs = []
        
        grouped_exercises = {}

        for s in sess["sets"]:
            ex = s["exercise_title"]
            m = s["muscle_group"]
            all_exercises.add(ex)
            
            total_vol += s["volume_kg"]
            if s["weight_kg"] > max_weight:
                max_weight = s["weight_kg"]
            ex_volumes[ex] = round(ex_volumes.get(ex, 0.0) + s["volume_kg"], 1)
            muscle_volumes[m] = round(muscle_volumes.get(m, 0.0) + s["volume_kg"], 1)

            # Direct set count (+1.0)
            muscle_sets_direct[m] = muscle_sets_direct.get(m, 0) + 1
            # Fractional set count (+1.0 to primary, +w to secondary)
            muscle_sets_fractional[m] = round(muscle_sets_fractional.get(m, 0.0) + 1.0, 2)
            for m_sec, w in s["secondary_muscles"]:
                muscle_sets_fractional[m_sec] = round(muscle_sets_fractional.get(m_sec, 0.0) + w, 2)

            if s["estimated_1rm"] > ex_max_orm.get(ex, 0.0):
                ex_max_orm[ex] = s["estimated_1rm"]
            if s["estimated_1rm"] > muscle_max_orm.get(m, 0.0):
                muscle_max_orm[m] = s["estimated_1rm"]
            if s["weight_kg"] > ex_max_weight.get(ex, 0.0):
                ex_max_weight[ex] = s["weight_kg"]
            if s["weight_kg"] > muscle_max_weight.get(m, 0.0):
                muscle_max_weight[m] = s["weight_kg"]

            if ex not in grouped_exercises:
                grouped_exercises[ex] = []
            grouped_exercises[ex].append(s)

        for ex, max_orm in ex_max_orm.items():
            if max_orm > 0:
                prev_best = exercise_history_max.get(ex, 0.0)
                if max_orm > prev_best:
                    m = grouped_exercises[ex][0]["muscle_group"]
                    sess_prs.append({
                        "exercise": ex,
                        "muscle_group": m,
                        "new_orm": max_orm,
                        "prev_best": prev_best
                    })
                    exercise_history_max[ex] = max_orm
                    for s in sess["sets"]:
                        if s["exercise_title"] == ex and s["estimated_1rm"] == max_orm:
                            s["is_pr"] = True

        sum_orm = round(sum(ex_max_orm.values()), 1)

        sess["total_volume"] = round(total_vol, 1)
        sess["max_weight"] = round(max_weight, 1)
        sess["exercise_volumes"] = ex_volumes
        sess["exercise_max_orm"] = ex_max_orm
        sess["exercise_max_weight"] = ex_max_weight
        sess["muscle_volumes"] = muscle_volumes
        sess["muscle_max_orm"] = muscle_max_orm
        sess["muscle_max_weight"] = muscle_max_weight
        sess["muscle_sets_direct"] = muscle_sets_direct
        sess["muscle_sets_fractional"] = muscle_sets_fractional
        sess["routine_category"] = detect_routine_category(sess["title"], sess["sets"])
        sess["sum_orm"] = sum_orm
        sess["prs_achieved"] = sess_prs
        sess["pr_count"] = len(sess_prs)
        sess["total_sets"] = len(sess["sets"])
        sess["total_reps"] = sum(s["reps"] for s in sess["sets"])
        sess["grouped_exercises"] = grouped_exercises

    exercise_muscle_map = EXERCISE_MUSCLE_MAP.copy()
    exercise_secondary_map = EXERCISE_SECONDARY_MUSCLES.copy()
    for title in all_exercises:
        exercise_muscle_map[title], exercise_secondary_map[title] = exercise_muscles(title)
    exercise_balance_map = {ex: infer_biomechanics(ex) for ex in exercise_muscle_map}

    # Second pass: compute biomechanically balanced metrics (equivalent kg)
    for sess in sorted_sessions:
        bal_total_vol = 0.0
        bal_max_weight = 0.0
        bal_ex_volumes = {}
        bal_muscle_volumes = {}
        bal_muscle_volumes_fractional = {}
        muscle_volumes_fractional = {}
        bal_ex_max_orm = {}
        bal_muscle_max_orm = {}
        bal_ex_max_weight = {}
        bal_muscle_max_weight = {}

        for s in sess["sets"]:
            ex = s["exercise_title"]
            m = s["muscle_group"]
            bio = exercise_balance_map[ex]

            eq_weight = calc_balanced_weight(s["weight_kg"], s["reps"], m, bio, DEFAULT_BODYWEIGHT_KG)
            if eq_weight > 0 and s["reps"] > 0:
                bal_vol = round(eq_weight * s["reps"], 1)
                bal_orm = calc_1rm(eq_weight, s["reps"])
            else:
                bal_vol = 0.0
                bal_orm = 0.0

            s["balanced_weight"] = eq_weight
            s["balanced_volume"] = bal_vol
            s["balanced_1rm"] = bal_orm

            bal_total_vol += bal_vol
            if eq_weight > bal_max_weight:
                bal_max_weight = eq_weight
            bal_ex_volumes[ex] = round(bal_ex_volumes.get(ex, 0.0) + bal_vol, 1)
            bal_muscle_volumes[m] = round(bal_muscle_volumes.get(m, 0.0) + bal_vol, 1)

            # Fractional volumes (1.0x primary + w*secondary)
            muscle_volumes_fractional[m] = round(muscle_volumes_fractional.get(m, 0.0) + s["volume_kg"], 1)
            bal_muscle_volumes_fractional[m] = round(bal_muscle_volumes_fractional.get(m, 0.0) + bal_vol, 1)
            for m_sec, w in s["secondary_muscles"]:
                muscle_volumes_fractional[m_sec] = round(muscle_volumes_fractional.get(m_sec, 0.0) + s["volume_kg"] * w, 1)
                bal_muscle_volumes_fractional[m_sec] = round(bal_muscle_volumes_fractional.get(m_sec, 0.0) + bal_vol * w, 1)

            if bal_orm > bal_ex_max_orm.get(ex, 0.0):
                bal_ex_max_orm[ex] = bal_orm
            if bal_orm > bal_muscle_max_orm.get(m, 0.0):
                bal_muscle_max_orm[m] = bal_orm
            if eq_weight > bal_ex_max_weight.get(ex, 0.0):
                bal_ex_max_weight[ex] = eq_weight
            if eq_weight > bal_muscle_max_weight.get(m, 0.0):
                bal_muscle_max_weight[m] = eq_weight

        sess["balanced_total_volume"] = round(bal_total_vol, 1)
        sess["balanced_max_weight"] = round(bal_max_weight, 1)
        sess["balanced_exercise_volumes"] = bal_ex_volumes
        sess["balanced_muscle_volumes"] = bal_muscle_volumes
        sess["muscle_volumes_fractional"] = muscle_volumes_fractional
        sess["balanced_muscle_volumes_fractional"] = bal_muscle_volumes_fractional
        sess["balanced_exercise_max_orm"] = bal_ex_max_orm
        sess["balanced_muscle_max_orm"] = bal_muscle_max_orm
        sess["balanced_exercise_max_weight"] = bal_ex_max_weight
        sess["balanced_muscle_max_weight"] = bal_muscle_max_weight
        sess["balanced_sum_orm"] = round(sum(bal_ex_max_orm.values()), 1)
    
    file_stat = os.stat(filepath)
    mtime_str = datetime.fromtimestamp(file_stat.st_mtime).strftime("%d/%m/%Y %H:%M")
    return {
        "sessions": sorted_sessions,
        "exercises": sorted(all_exercises),
        "exercise_balance_map": exercise_balance_map,
        "exercise_muscle_map": exercise_muscle_map,
        "exercise_secondary_map": exercise_secondary_map,
        "total_rows": total_rows,
        "min_date": sorted_sessions[0]["date_day"] if sorted_sessions else "",
        "max_date": sorted_sessions[-1]["date_day"] if sorted_sessions else "",
        "source_info": f"{os.path.basename(filepath)} (Modificado: {mtime_str})",
    }


def save_csv_upload(stream, remaining):
    with tempfile.TemporaryDirectory(prefix=".upload-", dir=DATA_DIR) as staging_dir:
        staged_csv = os.path.join(staging_dir, os.path.basename(CSV_PATH))
        with open(staged_csv, "wb") as destination:
            while remaining:
                chunk = stream.read(min(remaining, 64 * 1024))
                if not chunk:
                    raise ValueError("la carga se interrumpió antes de recibir todo el archivo")
                destination.write(chunk)
                remaining -= len(chunk)

        parsed = parse_workout_csv(staged_csv, validate_export=True)
        os.chmod(staged_csv, 0o600)
        os.replace(staged_csv, CSV_PATH)
        CACHE.update(parsed)


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()

    def _is_local_origin(self):
        """Block cross-site requests: only accept calls coming from this local page."""
        origin = self.headers.get("Origin")
        if not origin:
            return True
        host = urllib.parse.urlparse(origin).hostname
        return host in ("localhost", "127.0.0.1")

    def do_GET(self):
        url_parsed = urllib.parse.urlparse(self.path)
        path = url_parsed.path

        if path == "/api/data":
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            
            resp_data = {
                "success": True,
                "sessions": CACHE["sessions"],
                "exercises": CACHE["exercises"],
                "exercise_muscle_map": CACHE["exercise_muscle_map"],
                "exercise_secondary_map": CACHE["exercise_secondary_map"],
                "exercise_balance_map": CACHE["exercise_balance_map"],
                "muscle_groups": CACHE["muscle_groups"],
                "muscle_rollup_map": CACHE["muscle_rollup_map"],
                "routine_categories": CACHE["routine_categories"],
                "min_date": CACHE["min_date"],
                "max_date": CACHE["max_date"],
                "total_rows": CACHE["total_rows"],
                "source_info": CACHE["source_info"]
            }
            self.wfile.write(json.dumps(resp_data, ensure_ascii=False).encode("utf-8"))
            return

        elif path == "/api/status":
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            resp = {
                "source_info": CACHE["source_info"],
                "session_count": len(CACHE["sessions"]),
                "min_date": CACHE["min_date"],
                "max_date": CACHE["max_date"],
                "exercises_count": len(CACHE["exercises"])
            }
            self.wfile.write(json.dumps(resp).encode("utf-8"))
            return

        return super().do_GET()

    def _receive_csv_upload(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            return 400, "No se pudo determinar el tamaño del CSV. Vuelve a seleccionarlo."

        if length <= 0:
            return 400, "El CSV está vacío. Selecciona una exportación de Hevy con sesiones."
        if length > MAX_UPLOAD_BYTES:
            return 413, "El CSV supera el límite de 50 MB."

        try:
            save_csv_upload(self.rfile, length)
        except (csv.Error, ValueError, OverflowError) as exc:
            return 400, f"No se pudo importar el CSV: {exc}. Se conservan los datos anteriores."
        except OSError as exc:
            self.log_error("CSV upload failed: %s", exc)
            return 500, "No se pudo guardar el CSV. Se conservan los datos anteriores."

        return 200, "CSV subido y procesado correctamente"

    def do_POST(self):
        url_parsed = urllib.parse.urlparse(self.path)
        path = url_parsed.path

        if path == "/api/upload":
            if not self._is_local_origin():
                self.send_error(403, "Forbidden origin")
                return
            status, message = self._receive_csv_upload()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(json.dumps({
                "success": status == 200,
                "message": message,
                "source_info": CACHE["source_info"],
                "session_count": len(CACHE["sessions"])
            }).encode("utf-8"))
            return

        self.send_error(404, "Endpoint not found")

def open_browser(port):
    time.sleep(1.2)
    url = f"http://localhost:{port}"
    print(f"🌐 Abriendo {url} en tu navegador...")
    try:
        webbrowser.open(url)
    except Exception:
        pass

def check_port_open(port):
    try:
        req = urllib.request.urlopen(f"http://127.0.0.1:{port}/api/status", timeout=1.5)
        return req.getcode() == 200
    except Exception:
        return False

def run_server(port=5555):
    if check_port_open(port):
        print(f"ℹ️ El servidor Hevy Analytics ya está en ejecución en http://localhost:{port}")
        open_browser(port)
        return

    if os.path.exists(CSV_PATH):
        load_and_parse_csv(CSV_PATH)
    elif os.path.exists(DOWNLOADS_CSV):
        load_and_parse_csv(DOWNLOADS_CSV)
    
    server_address = ("127.0.0.1", port)
    httpd = HTTPServer(server_address, DashboardHandler)
    print(f"🚀 Hevy Dashboard Server running at http://localhost:{port}")
    print(f"📊 Loaded {len(CACHE['sessions'])} sessions ({CACHE['source_info']})")
    
    threading.Thread(target=open_browser, args=(port,), daemon=True).start()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor detenido.")
        httpd.server_close()

if __name__ == "__main__":
    port = 5555
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            pass
    run_server(port)
