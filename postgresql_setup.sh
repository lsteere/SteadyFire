#!/bin/bash
# =============================================================================
# postgresql_setup.sh — One-time database setup for Auto Server
#
# Run this once after installing PostgreSQL.
# Requires sudo access to run commands as the postgres system user.
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="$SCRIPT_DIR/config.json"

# ---- Validate prerequisites -------------------------------------------------

if [ ! -f "$CONFIG" ]; then
    echo "ERROR: config.json not found."
    echo "       Copy config.example.json to config.json and edit it first."
    exit 1
fi

if ! command -v node &>/dev/null; then
    echo "ERROR: node is not installed."
    exit 1
fi

# ---- Read config ------------------------------------------------------------

DB_HOST=$(node -p "require('$CONFIG').db.host")
DB_PORT=$(node -p "require('$CONFIG').db.port")
DB_USER=$(node -p "require('$CONFIG').db.user")
DB_NAME=$(node -p "require('$CONFIG').db.database")

# ---- Banner -----------------------------------------------------------------

echo ""
echo "Auto Server — Database Setup"
echo "============================="
echo "  Host:     $DB_HOST:$DB_PORT"
echo "  Role:     $DB_USER"
echo "  Database: $DB_NAME"
echo ""

# ---- Password prompt --------------------------------------------------------

while true; do
    read -r -s -p "Enter password for role '$DB_USER': " DB_PASS
    echo
    if [ -z "$DB_PASS" ]; then
        echo "Password cannot be empty."
        continue
    fi
    read -r -s -p "Confirm password: " DB_PASS2
    echo
    if [ "$DB_PASS" = "$DB_PASS2" ]; then
        break
    fi
    echo "Passwords do not match, please try again."
    echo
done

echo ""
echo "Setting up PostgreSQL..."

# ---- Create role (if it doesn't exist) --------------------------------------
# createuser exits non-zero if the role already exists; suppress and continue.

sudo -u postgres createuser --no-superuser --no-createdb --no-createrole --login \
    "$DB_USER" 2>/dev/null \
    && echo "Role created: $DB_USER" \
    || echo "Role already exists, continuing: $DB_USER"

# ---- Set password -----------------------------------------------------------
# Uses psql -v to pass values. :'varname' interpolates as a properly-quoted
# SQL string literal, handling all special characters safely. :"varname"
# interpolates as a properly-quoted SQL identifier.

sudo -u postgres psql -v ON_ERROR_STOP=1 \
    -v "rolname=$DB_USER" \
    -v "pw=$DB_PASS" << 'ENDSQL'
ALTER ROLE :"rolname" WITH PASSWORD :'pw';
ENDSQL

echo "Password set."

# ---- Create database (if it doesn't exist) ----------------------------------
# CREATE DATABASE cannot run inside a transaction block, so it runs directly.
# \gset stores the query result as a psql variable; \if acts on it.

sudo -u postgres psql -v ON_ERROR_STOP=1 \
    -v "rolname=$DB_USER" \
    -v "dbname=$DB_NAME" << 'ENDSQL'
SELECT NOT EXISTS (SELECT FROM pg_database WHERE datname = :'dbname') AS create_db \gset
\if :create_db
    CREATE DATABASE :"dbname"
        ENCODING 'UTF8'
        LC_COLLATE 'C'
        LC_CTYPE 'C'
        TEMPLATE template0
        OWNER :"rolname";
    \echo 'Database created.'
\else
    \echo 'Database already exists, skipping creation.'
\endif
ENDSQL

# ---- Grant schema access (required for PostgreSQL 15+) ----------------------
# In PG15+, CREATE on the public schema is no longer granted to PUBLIC by
# default. This ensures the app role can create tables.

sudo -u postgres psql -d "$DB_NAME" -v ON_ERROR_STOP=1 \
    -v "rolname=$DB_USER" << 'ENDSQL'
GRANT ALL ON SCHEMA public TO :"rolname";
ENDSQL

echo "Schema access granted."

# ---- Apply schema -----------------------------------------------------------
# Run as the app role so it owns all tables from the start.

echo "Applying schema..."
PGPASSWORD="$DB_PASS" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
    -v ON_ERROR_STOP=1 < "$SCRIPT_DIR/schema.sql"
echo "Schema applied."

# ---- Apply seed data --------------------------------------------------------

echo "Applying seed data..."
PGPASSWORD="$DB_PASS" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
    -v ON_ERROR_STOP=1 < "$SCRIPT_DIR/seed.sql"
echo "Seed data applied."

# ---- Update config.json with the new password -------------------------------

node -e "
const fs   = require('fs');
const file = process.argv[1];
const pass = process.argv[2];
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
config.db.password = pass;
fs.writeFileSync(file, JSON.stringify(config, null, 4) + '\n');
console.log('Updated config.json with new password.');
" "$CONFIG" "$DB_PASS"

echo ""
echo "Setup complete. You can now start the server."
