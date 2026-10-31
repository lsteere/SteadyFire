#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)/connectedhomeip"
REPO_URL="https://github.com/project-chip/connectedhomeip.git"
SPARSE_PATH="src/app/zap-templates/zcl/data-model/chip"

if [ -d "$REPO_DIR/.git" ]; then
    echo "Repo already exists, pulling latest changes..."
    cd "$REPO_DIR"
    git pull
else
    echo "Cloning repo for the first time..."
    git clone --no-checkout --depth 1 "$REPO_URL" "$REPO_DIR"
    cd "$REPO_DIR"
    git sparse-checkout init --cone
    git sparse-checkout set "$SPARSE_PATH"
    git checkout
fi

echo "Done. XML files are at: $REPO_DIR/$SPARSE_PATH"