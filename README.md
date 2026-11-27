# Chennai petrol price

`price/chennai-petrol.json` holds today's Chennai petrol price. A GitHub Action
(`.github/workflows/price.yml`) refreshes it every morning. The SX4 OBD dashboard reads it so trip
costs use the day's price. The tablet app itself is on the `gh-pages` branch.
