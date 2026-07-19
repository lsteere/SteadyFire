// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import pg from 'pg';
const { Pool } = pg;

const pool = new Pool({
    host:     process.env.DB_HOST     || 'localhost',
    port:     process.env.DB_PORT     || 5432,
    database: process.env.DB_NAME     || 'auto_db',
    user:     process.env.DB_USER     || 'auto_server',
    password: process.env.DB_PASSWORD
});

export default pool;