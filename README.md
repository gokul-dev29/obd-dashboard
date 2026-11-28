# Chennai petrol price

`price/chennai-petrol.json` holds today's petrol price at BPCL Bharath Agencies, Chennai (the Chennai city price from Goodreturns if that page has none). A GitHub Action
(`.github/workflows/price.yml`) refreshes it every morning. The SX4 OBD dashboard reads it so trip
costs use the day's price. The tablet app itself is on the `gh-pages` branch.
