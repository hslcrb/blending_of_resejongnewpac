"""Local-only VWorld client: never log URLs, credentials, or raw errors."""
import json
import os
import time
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / '.vworld-cache'

def config():
    values = {}
    path = ROOT / '.env'
    if path.exists():
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            if line.strip() and not line.lstrip().startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                values[k.strip()] = v.strip().strip('"').strip("'")
    key = os.environ.get('VWORLD_API_KEY') or values.get('VWORLD_API_KEY')
    if not key:
        raise RuntimeError('VWORLD_API_KEY missing; use the local password form.')
    return key, os.environ.get('VWORLD_DOMAIN', values.get('VWORLD_DOMAIN', 'http://localhost'))

class Client:
    def __init__(self):
        self.key, self.domain = config()
        self.session = requests.Session()
        self.calls = 0

    def request(self, **params):
        query = dict(service='data', request='GetFeature', version='2.0', format='json',
                     crs='EPSG:5186', size=1000, geometry='true', attribute='true',
                     key=self.key, domain=self.domain)
        query.update(params)
        for attempt in range(3):
            try:
                self.calls += 1
                response = self.session.get('https://api.vworld.kr/req/data', params=query, timeout=60)
                response.raise_for_status()
                result = response.json()['response']
                if not isinstance(result, dict):
                    raise ValueError('Invalid response container')
            except (requests.RequestException, ValueError, KeyError, TypeError):
                if attempt < 2:
                    time.sleep(2 ** attempt)
                    continue
                raise RuntimeError('VWorld transport/JSON failure (URL and credentials suppressed).') from None
            status = result.get('status')
            if status == 'NOT_FOUND':
                return {'features': [], 'total': 0, 'pages': 0, 'page': int(params.get('page', 1))}
            if status != 'OK':
                error = result.get('error')
                code = str(error.get('code', 'UNKNOWN')) if isinstance(error, dict) else 'UNKNOWN'
                code = code if len(code) <= 100 and code.replace('_', '').isalnum() and self.key not in code else 'REDACTED'
                raise RuntimeError('VWorld API status: ' + code) from None
            try:
                features = result['result']['featureCollection']['features']
                if not isinstance(features, list) or any(not isinstance(f, dict) for f in features):
                    raise ValueError('Invalid features container')
                total = int(result['record']['total'])
                pages, current = int(result['page']['total']), int(result['page']['current'])
                if min(total, pages) < 0 or current < 1:
                    raise ValueError('Invalid pagination values')
                # Save only actual GIS data. API wrappers may echo request URLs.
                clean = json.loads(json.dumps(features).replace(self.key, '[REDACTED]'))
            except (KeyError, TypeError, ValueError, AttributeError):
                # Numeric conversion errors can contain the original server value.
                raise RuntimeError('VWorld response schema failure (raw values suppressed).') from None
            return {'features': clean, 'total': total, 'pages': pages, 'page': current}
        raise RuntimeError('VWorld retry budget exhausted.')

if __name__ == '__main__':
    client = Client()
    result = client.request(data='LT_C_ADSIGG_INFO', attrFilter='sig_cd:=:11110')
    CACHE.mkdir(exist_ok=True)
    (CACHE / 'jongno-boundary.json').write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
    print(json.dumps({'status':'OK', 'boundary_features':len(result['features']), 'total':result['total'], 'calls':client.calls}))
