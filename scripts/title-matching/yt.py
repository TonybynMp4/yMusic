"""Signed-out YouTube Music InnerTube calls, as the WEB_REMIX client."""
import json, urllib.request
def post(endpoint, body):
    body = {"context": {"client": {"clientName": "WEB_REMIX", "clientVersion": "1.20261201.01.00", "hl": "en", "gl": "US"}}, **body}
    req = urllib.request.Request(f"https://music.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false", json.dumps(body).encode(),
                                 {"Content-Type": "application/json", "User-Agent": "Mozilla/5.0", "Origin": "https://music.youtube.com"})
    return json.load(urllib.request.urlopen(req))
def find(o, k):
    """Every value under key k, anywhere in o."""
    if isinstance(o, dict):
        for a, b in o.items():
            if a == k: yield b
            yield from find(b, k)
    elif isinstance(o, list):
        for x in o: yield from find(x, k)
