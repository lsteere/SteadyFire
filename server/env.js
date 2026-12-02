// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import dotenv  from 'dotenv';
import path    from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });

// Whatever this process creates — the database and its backups, the Matter
// keys, the setup code — is this account's alone. Here because it must land
// before anything opens a file.
process.umask(0o077);
