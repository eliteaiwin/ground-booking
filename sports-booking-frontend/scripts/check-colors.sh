#!/usr/bin/env bash
# Fails if a component uses a hardcoded colour instead of a theme token (src/styles/tokens.css).
set -u
cd "$(dirname "$0")/.."
hits=$(grep -rnE --include='*.tsx' --include='*.jsx' --include='*.ts' --include='*.css' '#[0-9a-fA-F]{3,8}\b|rgba?\(|\b(bg|text|border|ring|fill|stroke|from|to|via)-(white|black|slate|gray|zinc|neutral|stone|green|emerald|red|amber|blue)(-[0-9]{2,3})?\b' src --exclude=tokens.css || true)
if [ -n "$hits" ]; then echo "Hardcoded colours found (use theme tokens):"; echo "$hits"; exit 1; fi
echo "Colour check passed"
