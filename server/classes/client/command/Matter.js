import { requireParams, requireMatter, MATTERJS_ENV_FILE, MATTERJS_SERVICE } from './_shared.js';
import { COMMANDS, EVENTS } from '../../../../shared/Shared.js';
import { exec } from 'child_process';
import { promises as fsp } from 'fs';
import path from 'path';

// ============================================================================
// MATTER HANDLERS — commissioning only (everything else is protocol-agnostic)
// ============================================================================

export function matterHandlers(app) {
    return {

        [COMMANDS.MATTER_SET_WIFI]: async (params, user) => {
            requireMatter(app);
            requireParams(params, ['ssid', 'password']);
            await app.Matter.setWifiCredentials(params.ssid, params.password);
            return { success: true };
        },

        [COMMANDS.MATTER_SET_THREAD]: async (params, user) => {
            requireMatter(app);
            requireParams(params, ['dataset']);
            await app.Matter.setThreadDataset(params.dataset);
            return { success: true };
        },

        [COMMANDS.MATTER_SET_BT_ADAPTER]: async (params, user) => {
            requireMatter(app);
            const adapter = parseInt(params.adapter, 10);
            if (isNaN(adapter) || adapter < 0) throw new Error('Invalid adapter index');

            // Check that the service file is configured to read the env file
            const serviceReady = await new Promise(resolve => {
                exec(`grep -q "EnvironmentFile" ${MATTERJS_SERVICE}`, err => resolve(!err));
            });
            if (!serviceReady) {
                const err = new Error('SETUP_REQUIRED');
                err.code    = 'SETUP_REQUIRED';
                err.envFile = MATTERJS_ENV_FILE;
                err.service = MATTERJS_SERVICE;
                throw err;
            }

            // Save to config and write env file (both user-owned, no sudo needed)
            await app.Config.write({ bluetooth_adapter: adapter });
            await fsp.mkdir(path.dirname(MATTERJS_ENV_FILE), { recursive: true });
            await fsp.writeFile(MATTERJS_ENV_FILE, `BLUETOOTH_ADAPTER=${adapter}\n`, 'utf8');

            // Restart matterjs-server
            await new Promise((resolve, reject) => {
                exec('sudo systemctl restart matterjs-server', (error, _stdout, stderr) => {
                    if (error) {
                        const err = new Error('PERMISSION_DENIED');
                        err.code  = 'PERMISSION_DENIED';
                        reject(err);
                    } else {
                        resolve();
                    }
                });
            });

            return { success: true };
        },

        [COMMANDS.MATTER_COMMISSION]: async (params, user, token, onProgress) => {
            requireMatter(app);
            requireParams(params, ['setupCode']);
            onProgress?.('Commissioning device...');
            const result  = await app.Matter.commissionWithCode(params.setupCode);
            const node_id = result.node_id;
            // syncNodeById is NOT called here — matterjs-server fires node_added
            // immediately after commissioning, which triggers the sync via the event handler.
            // Calling it here in parallel with the event handler causes a duplicate key race.
            app.broadcastEvent(EVENTS.DEVICE_ADDED, { node_id, result });
            return { node_id, result };
        },

    };
}
