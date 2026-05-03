#!/bin/bash
cd "$(dirname "$0")"

# Fetch fresh data if a scraper script exists
if [ -f "fetch_data.py" ]; then
  echo "Fetching data..."
  python3 fetch_data.py
fi

echo "Serving at http://localhost:8000"
cd frontend
python3 -m http.server 8000
