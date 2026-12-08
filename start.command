#!/bin/sh
cd "$(dirname "$0")" && (sleep 2; open http://localhost:8787) & cd "$(dirname "$0")" && node server.js
