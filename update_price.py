#!/usr/bin/env python3
"""Write today's Chennai petrol price to price/chennai-petrol.json (run daily by GitHub Actions).
The SX4 OBD dashboard (Mac and tablet) reads this file."""
import json, os, re, sys, time, urllib.request

URL = "https://www.goodreturns.in/petrol-price-in-chennai.html"
TITLE = re.compile(r"<title>[^<]*?\((\d{1,2})\w{0,2} (\w{3})\w*,? (\d{4})\)[^<]*?Rs\.?\s*([\d.]+)\s*/\s*Ltr", re.I)

html = urllib.request.urlopen(urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 (sx4-obd-pricebot)"}), timeout=30).read().decode("utf-8", "replace")
m = TITLE.search(html)
if not m:
    sys.exit("price not found on the page")
price = float(m.group(4))
if not 60 <= price <= 200:
    sys.exit("price out of range: %s" % price)
out = {"price": price, "date": "%s %s %s" % (m.group(1), m.group(2).title(), m.group(3)), "city": "Chennai",
       "fuel": "petrol", "source": "Goodreturns", "fetched": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "price", "chennai-petrol.json")
os.makedirs(os.path.dirname(path), exist_ok=True)
json.dump(out, open(path, "w"), indent=1)
print(out)
