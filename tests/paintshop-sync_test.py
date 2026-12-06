"""Exercise the browser and game Paintshop requests against an isolated profile database."""

from contextlib import closing
import json
import os
from pathlib import Path
import socket
import sqlite3
import struct
import subprocess
import tempfile
import time
import unittest
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import build_opener, ProxyHandler, Request


ROOT = Path(__file__).resolve().parents[1]


def tga(size, color):
    header = bytearray(18)
    header[2] = 2
    struct.pack_into('<HHB', header, 12, size, size, 24)
    return bytes(header) + color * (size * size)


class PaintshopSyncTest(unittest.TestCase):
    def test_deployed_garage_migration_keeps_favorites_and_stock_equipment(self):
        php = [os.environ.get('PHP', 'php')]
        if os.environ.get('PHP_PDO_SQLITE'):
            php += ['-d', 'extension=' + os.environ['PHP_PDO_SQLITE']]
        with tempfile.TemporaryDirectory() as state:
            path = Path(state) / 'profiles.sqlite'
            with closing(sqlite3.connect(path)) as db, db:
                schemas = ('schema.sql', 'schema-v2.sql', 'schema-v3.sql', 'schema-v4.sql')
                for schema in schemas:
                    db.executescript((ROOT / 'profile-service' / schema).read_text())
                db.executescript("""
                    ALTER TABLE garage_setups ADD COLUMN head TEXT NOT NULL DEFAULT 'doom';
                    ALTER TABLE garage_setups ADD COLUMN plate TEXT NOT NULL DEFAULT 'usa_california';
                    CREATE TABLE garage_favorites (
                        profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
                        slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 3), vehicle TEXT NOT NULL, paint TEXT NOT NULL,
                        wheels TEXT NOT NULL, head TEXT NOT NULL, plate TEXT NOT NULL, updated_at INTEGER NOT NULL,
                        PRIMARY KEY(profile_id, slot)
                    );
                    PRAGMA user_version=5;
                    INSERT INTO accounts VALUES ('driver', 'driver@example.invalid', 'fixture', 1, 1);
                    INSERT INTO profiles VALUES ('driver-profile', 'driver');
                    INSERT INTO garage_setups VALUES ('driver-profile', 'alpine', 'blue', 'svt_cobra', 1, 'doom', 'eu_austria');
                    INSERT INTO garage_favorites VALUES ('driver-profile', 2, 'viper', 'red', 'bbs_lm', 'sarge', 'eu_france', 1);
                """)
            for _ in range(2):
                subprocess.run([*php, str(ROOT / 'profile-service/init-db.php'), state], check=True, capture_output=True)
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (15,))
                self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
                self.assertEqual(db.execute('SELECT vehicle, paint, wheels, head, plate FROM garage_setups').fetchone(),
                                 ('alpine', 'blue', 'svt_cobra', 'doom', 'eu_austria'))
                self.assertEqual(db.execute('SELECT slot, vehicle, paint, wheels, head, plate FROM profile_favorites').fetchall(),
                                 [(2, 'viper', 'red', 'bbs_lm', 'sarge', 'eu_france')])

    def test_only_linked_device_retrieves_the_selected_revision(self):
        php = [os.environ.get('PHP', 'php')]
        if os.environ.get('PHP_PDO_SQLITE'):
            php += ['-d', 'extension=' + os.environ['PHP_PDO_SQLITE']]
        with tempfile.TemporaryDirectory() as state:
            subprocess.run([*php, str(ROOT / 'profile-service/init-db.php'), state], check=True, capture_output=True)
            password = 'Synthetic paint fixture'
            password_hash = subprocess.check_output(
                [*php, '-r', 'echo password_hash($argv[1], PASSWORD_DEFAULT);', '--', password]).decode()
            with closing(sqlite3.connect(Path(state) / 'profiles.sqlite')) as db, db:
                for user in ('owner', 'other'):
                    db.execute('INSERT INTO accounts VALUES (?, ?, ?, 1, 1)', (user, user + '@example.invalid', password_hash))
                    db.execute('INSERT INTO profiles VALUES (?, ?)', ('profile-' + user, user))

            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                address = f'127.0.0.1:{sock.getsockname()[1]}'
            origin = 'http://' + address
            api = origin + '/api/profile.php'
            client = build_opener(ProxyHandler({}))
            env = dict(os.environ, Q3RALLY_PROFILE_DIR=state, Q3RALLY_PROFILE_ORIGIN=origin)
            with subprocess.Popen([*php, '-d', 'session.save_path=' + state, '-S', address, '-t', str(ROOT)],
                                  env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as server:
                try:
                    for _ in range(100):
                        try:
                            with client.open(api, timeout=1) as response:
                                self.assertEqual(response.status, 200)
                            break
                        except URLError:
                            time.sleep(.05)
                    else:
                        self.fail('Profile test server did not start')

                    def post(body, cookie='', data=None, request_origin=origin, creator=None, bay=None):
                        url = api
                        headers = {'Content-Type': 'application/json', 'Cookie': cookie}
                        if request_origin:
                            headers['Origin'] = request_origin
                        if data is None:
                            data = json.dumps(body).encode()
                        else:
                            headers['Content-Type'] = 'application/octet-stream'
                            if creator is None:
                                url += '?paintshop_design=' + body['id']
                                if bay:
                                    url += '&slot=' + str(bay['slot']) + '&revision=' + str(bay['revision'])
                                    headers['X-Paintshop-Design'] = quote(json.dumps(body))
                            else:
                                url += '?paintshop_publish=' + body['id']
                                headers['X-Paintshop-Publication'] = quote(json.dumps({'author': creator, 'design': body}))
                        request = Request(url, data=data, headers=headers)
                        try:
                            response = client.open(request, timeout=3)
                        except HTTPError as error:
                            response = error
                        with response:
                            value = response.read() if response.headers.get_content_type() == 'application/octet-stream' else json.load(response)
                            return response.code, value, response.headers

                    def sign_in(user):
                        status, _, headers = post({'action': 'login', 'email': user + '@example.invalid', 'password': password})
                        self.assertEqual(status, 200)
                        return headers['Set-Cookie'].split(';')[0]

                    owner, other = sign_in('owner'), sign_in('other')
                    code, response, _ = post({'action': 'paintshop_save', 'name': 'Rally',
                                              'baseColor': '#ec531b', 'stripeColor': '#ffffff',
                                              'stripes': 'twin', 'raceNumber': '27'}, owner)
                    self.assertEqual(code, 201)
                    design = response['design']
                    self.assertEqual(design['roofColor'], '')
                    disabled = dict(design, action='paintshop_save', stripes='none', stripePattern='single')
                    self.assertEqual(post(disabled, owner)[0], 200)
                    reopened = post({'action': 'paintshop_list'}, owner)[1]['designs'][0]
                    self.assertEqual((reopened['stripes'], reopened['stripePattern']), ('none', 'single'))
                    reenabled = dict(reopened, action='paintshop_save', stripes=reopened['stripePattern'])
                    self.assertEqual(post(reenabled, owner)[1]['design']['stripes'], 'single')
                    textures = tga(512, b'\x11\x22\x33') + tga(128, b'\x44\x55\x66')
                    self.assertEqual(post(design, other, textures)[0], 404)
                    self.assertEqual(post(design, owner, textures, 'https://other.invalid')[0], 403)
                    self.assertEqual(post(design, owner, textures[:-1])[0], 400)
                    self.assertEqual(post(design, owner, textures)[0], 200)

                    _, device, _ = post({'action': 'device_start'}, request_origin='')
                    setup = {'action': 'device_setup', 'token': device['token'], 'vehicle': 'alpine', 'paintshop': 1}
                    self.assertEqual(post(setup, request_origin='')[0], 202)
                    self.assertEqual(post({'action': 'device_approve', 'code': device['code']}, owner)[0], 200)
                    _, response, _ = post(setup, request_origin='')
                    paint = response['setup']
                    self.assertTrue(paint['paint'].startswith('paintshop_'))
                    self.assertEqual(paint['wheels'], 'svt_cobra')
                    download = {'action': 'device_paintshop', 'token': device['token'],
                                'paint': paint['paint'], 'checksum': paint['paintshopChecksum']}
                    self.assertEqual(post(download, request_origin='')[:2], (200, textures))
                    favorite = {'action': 'device_favorite', 'token': device['token'], 'slot': 0,
                                'vehicle': 'alpine', 'paint': paint['paint'], 'wheels': 'svt_cobra',
                                'head': 'classic', 'plate': 'usa_california'}
                    self.assertEqual(post(dict(favorite, plate='../bad'), request_origin='')[0], 400)
                    self.assertEqual(post(favorite, request_origin='')[0], 200)
                    favorite_paint = {'action': 'favorite_paint', 'slot': 0, 'paint': paint['paint']}
                    self.assertEqual(post(favorite_paint, owner)[:2], (200, textures))
                    self.assertEqual(post(favorite_paint)[0], 401)
                    self.assertEqual(post(favorite_paint, other)[0], 404)
                    viper = dict(favorite, vehicle='viper', paint='blue', slot=3)
                    self.assertEqual(post(viper, request_origin='')[0], 200)
                    self.assertEqual(post(dict(viper, paint='red'), request_origin='')[0], 200)
                    favorites = post({'action': 'favorites_list'}, owner)[1]['favorites']
                    self.assertEqual([(row['slot'], row['vehicle'], row['paintName']) for row in favorites],
                                     [(0, 'alpine', 'Rally'), (3, 'viper', None)])
                    self.assertEqual(favorites[1]['paint'], 'red')
                    self.assertEqual(post({'action': 'favorites_list'}, other)[1]['favorites'], [])
                    self.assertEqual(post(setup, request_origin='')[1]['favorites'], favorites)
                    old_client = dict(setup)
                    old_client.pop('paintshop')
                    self.assertIsNone(post(old_client, request_origin='')[1]['setup'])
                    for vehicle, position in [('viper', 'roof'), ('roadster', 'rear')]:
                        new_design = dict(design, action='paintshop_save', id='', vehicle=vehicle, numberPosition=position)
                        status, selected, _ = post(new_design, owner)
                        self.assertEqual(status, 201)
                        self.assertEqual(selected['design']['numberPosition'], position)
                        if vehicle == 'roadster':
                            self.assertEqual(post(dict(new_design, numberPosition='roof'), owner)[0], 400)
                        self.assertEqual(post(selected['design'], owner, textures)[0], 200)
                        vehicle_setup = dict(setup, paintshop=2, vehicle=vehicle)
                        _, selected_setup, _ = post(vehicle_setup, request_origin='')
                        self.assertIn('paintshopChecksum', selected_setup['setup'])
                        self.assertIsNone(post(dict(vehicle_setup, paintshop=1), request_origin='')[1]['setup'])
                        vehicle_download = dict(download, vehicle=vehicle, paint=selected_setup['setup']['paint'],
                                                checksum=selected_setup['setup']['paintshopChecksum'])
                        self.assertEqual(post(vehicle_download, request_origin='')[:2], (200, textures))
                        self.assertEqual(post(dict(vehicle_download, vehicle='camaro'), request_origin='')[0], 404)
                    self.assertEqual(post(setup, request_origin='')[1]['setup']['paint'], paint['paint'])
                    camaro = dict(design, action='paintshop_save', id='', vehicle='camaro',
                                  numberPosition='roof', roofColor='#80B51D')
                    code, selected, _ = post(camaro, owner)
                    self.assertEqual(code, 201)
                    self.assertEqual(selected['design']['roofColor'], '#80b51d')
                    icon = tga(128, b'\x44\x55\x66')
                    layers = [tga(512, bytes([index, 0, 0])) for index in range(4)]
                    camaro_upload = b''.join(layers) + icon
                    self.assertEqual(post(selected['design'], owner, textures)[0], 400)
                    broken_layer = layers[0] + bytes(len(layers[1])) + layers[2] + layers[3] + icon
                    self.assertEqual(post(selected['design'], owner, broken_layer)[0], 400)
                    self.assertEqual(post(selected['design'], owner, camaro_upload)[0], 200)
                    camaro_setup = dict(setup, paintshop=3, vehicle='camaro')
                    _, response, _ = post(camaro_setup, request_origin='')
                    camaro_paint = response['setup']
                    self.assertIsNone(post(dict(camaro_setup, paintshop=2), request_origin='')[1]['setup'])
                    self.assertEqual(post(dict(download, vehicle='camaro', paint=camaro_paint['paint'],
                                               checksum=camaro_paint['paintshopChecksum']), request_origin='')[:2],
                                     (200, camaro_upload))
                    for vehicle, position in [('db12', 'hood'), ('gravelord', 'roof'), ('gremlin', 'hood'),
                                              ('macdaddy', 'rear'), ('reaper', 'hood'), ('cobra', 'hood'),
                                              ('bountyhunter', 'roof'), ('cutlass', 'roof'), ('ridgeback', 'hood'),
                                              ('mustang', 'roof'), ('gt500', 'hood'), ('skyline', 'roof'), ('gtr', 'hood')]:
                        new_design = dict(design, action='paintshop_save', id='', vehicle=vehicle, numberPosition=position)
                        status, selected, _ = post(new_design, owner)
                        self.assertEqual(status, 201)
                        self.assertEqual(post(selected['design'], owner, textures)[0], 200)
                        request = dict(setup, paintshop=4, vehicle=vehicle)
                        selected_paint = post(request, request_origin='')[1]['setup']
                        self.assertIn('paintshopChecksum', selected_paint)
                        self.assertIsNone(post(dict(request, paintshop=3), request_origin='')[1]['setup'])
                        self.assertEqual(post(dict(download, vehicle=vehicle, paint=selected_paint['paint'],
                                                   checksum=selected_paint['paintshopChecksum']), request_origin='')[:2],
                                         (200, textures))
                    sticker = {'id': 'flag_de', 'surface': 'hood', 'x': 20, 'y': -12,
                               'scale': 70, 'rotation': 30, 'color': '#ffffff'}
                    placement = {'texture': 0, 'mesh': 'b_main_7', 'face': 10, 'u': 92, 'v': 322}
                    recipe = json.dumps([sticker, dict(sticker, placement=placement, flipX=True),
                                         dict(sticker, id='mark_sos', placement=placement)], separators=(',', ':'))
                    self.assertEqual(post(dict(reenabled, stickers=json.dumps([dict(sticker, id='../x')])), owner)[0], 400)
                    self.assertEqual(post(dict(reenabled, stickers=json.dumps([dict(sticker, surface='window')])), owner)[0], 400)
                    self.assertEqual(post(dict(reenabled, stickers=json.dumps([sticker] * 9)), owner)[0], 400)
                    for invalid in [dict(placement, texture=1), dict(placement, u=512), dict(placement, mesh='../mesh')]:
                        self.assertEqual(post(dict(reenabled, stickers=json.dumps([dict(sticker, placement=invalid)])), owner)[0], 400)
                    self.assertEqual(post(dict(reenabled, roofColor='orange'), owner)[0], 400)
                    catalog = json.loads((ROOT / 'src/data/paintshopVehicles.json').read_text())
                    for vehicle, template in catalog.items():
                        panel_paint = dict(reenabled, id='', vehicle=vehicle,
                                           numberPosition=next(iter(template['numbers'])), roofColor='#008844')
                        status, result, _ = post(panel_paint, owner)
                        self.assertEqual(status, 201, vehicle)
                        self.assertEqual(result['design']['roofColor'], '#008844', vehicle)
                    saved_design = post(dict(reenabled, stickers=recipe, roofColor='#283453'), owner)[1]['design']
                    self.assertEqual(saved_design['stickers'], recipe)
                    self.assertEqual(saved_design['roofColor'], '#283453')
                    gallery = {'action': 'paintshop_gallery_list'}
                    self.assertEqual(post(gallery)[1]['entries'], [])
                    self.assertEqual(post(saved_design, other, textures, creator='Other')[0], 404)
                    self.assertEqual(post(saved_design, owner, textures, 'https://other.invalid', creator='Rally Maker')[0], 403)
                    self.assertEqual(post(design, owner, textures, creator='Rally Maker')[0], 409)
                    self.assertEqual(post(saved_design, owner, textures[:-1], creator='Rally Maker')[0], 400)
                    code, response, _ = post(saved_design, owner, textures, creator='Rally Maker')
                    self.assertEqual(code, 201)
                    public_version = response['publication']['version']
                    card = post(dict(gallery, vehicle='alpine'))[1]['entries'][0]
                    self.assertEqual(card, {'version': public_version, 'name': 'Rally', 'vehicle': 'alpine',
                                            'author': 'Rally Maker', 'paint': paint['paint']})
                    self.assertEqual(post(dict(gallery, vehicle='viper'))[1]['entries'], [])
                    self.assertEqual(post(dict(gallery, before=str(public_version)))[1]['entries'], [])
                    with client.open(api + '?gallery_preview=' + str(public_version)) as preview:
                        self.assertEqual(preview.headers.get_content_type(), 'image/bmp')
                        image = preview.read()
                        self.assertEqual(struct.unpack_from('<2sI', image), (b'BM', len(image)))
                        self.assertEqual(struct.unpack_from('<II', image, 18), (128, 128))
                        self.assertEqual(image[54:], textures[-128*128*3:])
                    with client.open(api + '?gallery_textures=' + str(public_version)) as asset:
                        self.assertEqual(asset.read(), textures)
                    install = {'action': 'paintshop_gallery_install', 'version': str(public_version)}
                    self.assertEqual(post(install)[0], 401)
                    installed = post(install, other)[1]['design']
                    self.assertNotEqual(installed['id'], design['id'])
                    self.assertEqual(installed['stickers'], recipe)
                    self.assertEqual(installed['roofColor'], saved_design['roofColor'])
                    self.assertEqual(post(dict(installed, action='paintshop_save'), other)[0], 200)
                    self.assertEqual(post(install, other)[1]['design'], installed)
                    self.assertEqual(post({'action': 'paintshop_list'}, other)[1]['designs'], [installed])
                    self.assertEqual(post({'action': 'paintshop_gallery_mine'}, other)[1]['publications'], [])
                    gallery_bay = dict(install, slot='2', revision='empty')
                    status, result, _ = post(gallery_bay, other)
                    self.assertEqual(status, 200)
                    self.assertEqual([(row['slot'], row['paint'], row['readyForGame']) for row in result['favorites']],
                                     [(2, paint['paint'], 1)])
                    self.assertEqual(post(gallery_bay, other)[0], 409)
                    self.assertEqual(post({'action': 'favorite_design', 'slot': '2', 'revision': '0'}, other)[1]['design'], installed)
                    self.assertEqual(post({'action': 'favorite_design', 'slot': '2', 'revision': '0'}, owner)[0], 409)
                    unpublish = {'action': 'paintshop_gallery_unpublish', 'id': design['id']}
                    self.assertEqual(post(unpublish, other)[0], 404)
                    _, recipient, _ = post({'action': 'device_start'}, request_origin='')
                    self.assertEqual(post({'action': 'device_approve', 'code': recipient['code']}, other)[0], 200)
                    recipient_setup = dict(setup, token=recipient['token'])
                    recipient_download = dict(download, token=recipient['token'])
                    recipient_paint = post(recipient_setup, request_origin='')[1]['setup']
                    self.assertEqual({key: recipient_paint[key] for key in paint}, paint)
                    self.assertEqual(post(recipient_download, request_origin='')[:2], (200, textures))
                    revised = post(dict(saved_design, action='paintshop_save', name='Rally II', roofColor=''), owner)[1]['design']
                    self.assertEqual(revised['roofColor'], '')
                    self.assertEqual(post(gallery)[1]['entries'], [card])
                    modified_upload = textures[:-1] + b'\x00'
                    new_version = post(revised, owner, modified_upload, creator='Rally Maker')[1]['publication']['version']
                    self.assertGreater(new_version, public_version)
                    self.assertEqual(post(install, other)[0], 404)
                    self.assertEqual(post(gallery)[1]['entries'][0]['name'], 'Rally II')
                    self.assertEqual(post(unpublish, owner)[0], 200)
                    self.assertEqual(post(gallery)[1]['entries'], [])
                    self.assertEqual(post(dict(install, version=str(new_version)), other)[0], 404)
                    with self.assertRaises(HTTPError) as gone:
                        client.open(api + '?gallery_textures=' + str(new_version))
                    self.assertEqual(gone.exception.code, 404)
                    self.assertEqual(post(recipient_download, request_origin='')[:2], (200, textures))

                    self.assertEqual(post(design, owner, modified_upload)[0], 200)
                    self.assertEqual(post(download, request_origin='')[:2], (200, textures))
                    self.assertEqual(post(favorite_paint, owner)[:2], (200, textures))
                    self.assertEqual(post(dict(favorite, wheels='bbs_rs'), request_origin='')[0], 200)
                    self.assertEqual(post(favorite_paint, owner)[:2], (200, textures))
                    self.assertEqual(post(dict(favorite, paint='blue'), request_origin='')[0], 200)
                    self.assertEqual(post(favorite_paint, owner)[0], 404)
                    self.assertEqual(post(download, request_origin='')[0], 404)

                    stock = {'action': 'favorite_save', 'slot': '1', 'revision': 'empty', 'vehicle': 'alpine',
                             'paint': 'blue', 'wheels': 'bbs_lm', 'head': 'doom', 'plate': 'eu_austria'}
                    code, response, _ = post(stock, owner)
                    self.assertEqual(code, 200)
                    bay = next(row for row in response['favorites'] if row['slot'] == 1)
                    self.assertEqual(bay['readyForGame'], 1)
                    self.assertEqual(post(stock, owner)[0], 409)
                    self.assertEqual(post(setup, request_origin='')[1]['setup']['paint'], 'blue')
                    self.assertEqual(post(revised, owner, modified_upload, bay=bay)[0], 200)
                    queued = post(setup, request_origin='')[1]['setup']
                    self.assertEqual(queued['wheels'], 'bbs_lm')
                    self.assertEqual((queued['head'], queued['plate']), ('doom', 'eu_austria'))
                    queued_download = dict(download, paint=queued['paint'], checksum=queued['paintshopChecksum'])
                    self.assertEqual(post(queued_download, request_origin='')[:2], (200, modified_upload))
                    status, result, _ = post(dict(favorite, slot=2, paint=queued['paint']), request_origin='')
                    self.assertEqual(status, 200)
                    self.assertTrue(result['saved'])
                    archived = post({'action': 'favorite_design', 'slot': '2', 'revision': '0'}, owner)[1]['design']
                    self.assertEqual(archived, revised)
                    self.assertEqual(post(dict(favorite_paint, slot=2, paint=queued['paint']), owner)[:2], (200, modified_upload))
                    self.assertEqual(post({'action': 'favorite_apply', 'slot': '0', 'revision': '2'}, owner)[0], 200)
                    self.assertEqual(post(setup, request_origin='')[1]['setup']['paint'], 'blue')
                    self.assertEqual(post({'action': 'favorite_apply', 'slot': '1', 'revision': '1'}, owner)[0], 200)
                    self.assertEqual(post(setup, request_origin='')[1]['setup']['paint'], queued['paint'])

                    self.assertEqual(post({'action': 'garage', 'vehicle': 'alpine', 'paint': 'blue', 'wheels': 'svt_cobra'}, owner)[0], 200)
                    self.assertEqual(post(setup, request_origin='')[1]['setup']['paint'], 'blue')
                    self.assertIn('paintshopChecksum', post(dict(setup, paintshop=2, vehicle='viper'), request_origin='')[1]['setup'])
                    self.assertEqual(post({'action': 'device_revoke'}, owner)[0], 200)
                    self.assertEqual(post(download, request_origin='')[0], 401)
                    self.assertEqual(post(favorite, request_origin='')[0], 401)
                finally:
                    server.terminate()
                    server.wait(timeout=5)


if __name__ == '__main__':
    unittest.main()
