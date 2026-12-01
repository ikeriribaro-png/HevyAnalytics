import http.client
import json
from pathlib import Path
import socket
import tempfile
import threading
import unittest
from unittest.mock import patch

import server


HEADER = b"title,start_time,exercise_title,weight_kg,reps\n"
PREVIOUS = HEADER + b'Anterior,"25 nov 2026, 18:00",Bench Press (Barbell),50,8\n'
REPLACEMENT = HEADER + b'Nuevo,"27 nov 2026, 18:00",Bench Press (Barbell),55,8\n'


class QuietHandler(server.DashboardHandler):
    def log_message(self, *_):
        pass


class UploadTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.active = self.folder / 'hevy_workouts.csv'
        self.active.write_bytes(PREVIOUS)
        state = patch.multiple(server, CSV_PATH=str(self.active), DATA_DIR=str(self.folder), CACHE=server.CACHE.copy())
        state.start()
        self.addCleanup(state.stop)
        self.assertTrue(server.load_and_parse_csv(str(self.active))[0])

        self.httpd = server.HTTPServer(('127.0.0.1', 0), QuietHandler)
        worker = threading.Thread(target=self.httpd.serve_forever, kwargs={'poll_interval': 0.02})
        worker.start()

        def stop_server():
            self.httpd.shutdown()
            worker.join()
            self.httpd.server_close()

        self.addCleanup(stop_server)
        self.before = self.request('GET', '/api/data')[1]

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection(*self.httpd.server_address, timeout=3)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            response = conn.getresponse()
            return response.status, json.loads(response.read())
        finally:
            conn.close()

    def assert_previous_preserved(self):
        self.assertEqual(self.active.read_bytes(), PREVIOUS)
        self.assertEqual(self.request('GET', '/api/data')[1], self.before)
        self.assertEqual(list(self.folder.glob('.upload-*')), [])

    def test_invalid_uploads_preserve_disk_and_dashboard(self):
        for content in (
            b'', HEADER, b'columna,incorrecta\n1,2\n',
            HEADER + b'Mal,8 mesinvalido 2026,Bench Press (Barbell),50,8\n',
            HEADER + b'Mal,"27 nov 2026, 18:00",Bench Press (Barbell),nan,8\n',
            REPLACEMENT + b'"campo sin cerrar\n',
            REPLACEMENT + b'\xff',
        ):
            with self.subTest(content=content):
                status, result = self.request('POST', '/api/upload', content)
                self.assertEqual(status, 400)
                self.assertFalse(result['success'])
                self.assert_previous_preserved()

    def test_interrupted_upload_preserves_complete_previous_csv(self):
        with socket.create_connection(self.httpd.server_address, timeout=3) as sock:
            size = len(REPLACEMENT) + 10
            sock.sendall(f'POST /api/upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: {size}\r\n\r\n'.encode() + REPLACEMENT)
            sock.shutdown(socket.SHUT_WR)
            response = http.client.HTTPResponse(sock)
            response.begin()
            self.assertEqual(response.status, 400)
            self.assertIn('interrumpió', json.loads(response.read())['message'])
        self.assert_previous_preserved()

    def test_invalid_size_and_failed_replacement_preserve_previous_csv(self):
        for length, expected_status in [('mal', 400), (str(server.MAX_UPLOAD_BYTES + 1), 413)]:
            status, result = self.request('POST', '/api/upload', headers={'Content-Length': length})
            self.assertEqual(status, expected_status)
            self.assertFalse(result['success'])
            self.assert_previous_preserved()

        with patch.object(server.os, 'replace', side_effect=PermissionError('error sintético')):
            status, result = self.request('POST', '/api/upload', REPLACEMENT)
        self.assertEqual(status, 500)
        self.assertIn('Se conservan los datos anteriores', result['message'])
        self.assert_previous_preserved()

    def test_valid_upload_replaces_disk_and_dashboard_without_title_column(self):
        short_csv = b'start_time,exercise_title,weight_kg,reps\n"27 Nov 2026, 18:00",Bench Press (Barbell),55,8\n'
        status, result = self.request('POST', '/api/upload', short_csv)
        self.assertEqual(status, 200)
        self.assertTrue(result['success'])
        self.assertEqual(self.active.read_bytes(), short_csv)
        self.assertEqual(self.request('GET', '/api/data')[1]['sessions'][0]['title'], 'Entrenamiento')
        self.assertEqual(list(self.folder.glob('.upload-*')), [])
