#!/usr/bin/env python3
"""Write today's petrol price to price/chennai-petrol.json (run daily by GitHub Actions).
First the owner's usual pump (BPCL Bharath Agencies, Chennai), then the Chennai city price on
Goodreturns. The SX4 OBD dashboard (Chrome version, and the others as a last fallback) reads this file."""
import json, os, re, sys, time, urllib.request

BPCL = "https://hellobpcl.in/rolocator/petrol-pumps/bharat-petroleum-petrol-pump-bharath-agencies-tiruva-chennai-228983"
GOODRETURNS = "https://www.goodreturns.in/petrol-price-in-chennai.html"
BPCL_JSON = re.compile(r'\\?"name\\?"\s*:\s*\\?"Petrol\\?"\s*,\s*\\?"price\\?"\s*:\s*\\?"(\d{2,3}(?:\.\d{1,2})?)')
BPCL_TEXT = re.compile(r"Product Prices\W+Petrol\W+(?:\u20b9|Rs\.?)?\W*(\d{2,3}\.\d{1,2})", re.I)
TITLE = re.compile(r"<title>[^<]*?\((\d{1,2})\w{0,2} (\w{3})\w*,? (\d{4})\)[^<]*?Rs\.?\s*([\d.]+)\s*/\s*Ltr", re.I)


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (sx4-obd-pricebot)"})
    return urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")


def bpcl():
    html = get(BPCL)
    m = BPCL_JSON.search(html) or BPCL_TEXT.search(re.sub(r"<[^>]+>", " | ", html).replace("&#x27;", "'"))
    if not m:
        raise ValueError("no price on the BPCL page")
    ist = time.gmtime(time.time() + 5.5 * 3600)
    return float(m.group(1)), "%d %s" % (ist.tm_mday, time.strftime("%b %Y", ist)), "BPCL Bharath Agencies"


def goodreturns():
    m = TITLE.search(get(GOODRETURNS))
    if not m:
        raise ValueError("no price on Goodreturns")
    return float(m.group(4)), "%s %s %s" % (m.group(1), m.group(2).title(), m.group(3)), "Goodreturns, Chennai"


for source in (bpcl, goodreturns):
    try:
        price, date, name = source()
        if 60 <= price <= 200:
            break
    except Exception as e:
        print("skipped", source.__name__, e)
else:
    sys.exit("no source had a price")
out = {"price": price, "date": date, "city": "Chennai", "fuel": "petrol", "source": name,
       "fetched": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "price", "chennai-petrol.json")
os.makedirs(os.path.dirname(path), exist_ok=True)
json.dump(out, open(path, "w"), indent=1)
print(out)
