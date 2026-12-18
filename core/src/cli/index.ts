/**
 * `colony` — admin CLI inside the container:
 *   docker exec colony colony setup-code            show the one-time setup code
 *   docker exec colony colony setup-code --status   print "pending" or "complete"
 *   docker exec colony colony setup-code --plain    just the code (for scripts)
 *   docker exec colony colony reset-admin           temporary admin password, 2FA off
 */
import { parseArgs } from 'node:util';
import { resetAdmin } from '../auth/resetAdmin.js';
import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { box, readSetupCode } from '../setup/setupCode.js';

const HELP = `Usage: colony <command>

Commands:
  setup-code [--status|--plain]
                          Show the one-time setup code (until setup is finished)
  reset-admin             Reset the admin password and 2FA
  help                    Show this help
`;

async function setupCode(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { status: { type: 'boolean' }, plain: { type: 'boolean' } },
  });
  const config = loadConfig();
  const { db, pool } = createDb(config.databaseUrl);
  try {
    const s = await readSetupCode(db, config.dataDir);
    if (values.status) {
      console.log(s?.status ?? 'unknown');
      return s ? 0 : 1;
    }
    if (!s) {
      console.error('No setup code yet. Is Colony still starting? Check: docker logs colony');
      return 1;
    }
    if (s.status === 'complete') {
      console.log('Setup is already complete. Sign in with your admin account.');
      console.log('Forgot the password? Run: docker exec colony colony reset-admin');
      return 0;
    }
    console.log(values.plain ? s.code : box(['Colony setup code', '', s.code]));
    return 0;
  } finally {
    await pool.end();
  }
}

async function resetAdminCmd(): Promise<number> {
  const config = loadConfig();
  const { db, pool } = createDb(config.databaseUrl);
  try {
    const r = await resetAdmin(db);
    if (!r) {
      console.error('There is no admin account yet. Finish setup with: colony setup-code');
      return 1;
    }
    console.log(
      box([
        'Admin password reset.',
        '',
        `Username:            ${r.username}`,
        `Temporary password:  ${r.password}`,
        '',
        'Sign in with it; Colony will ask you to choose a new one.',
        'Two-factor authentication was switched off; turn it back on',
        'under Settings → Security. All sessions were signed out.',
      ]),
    );
    return 0;
  } finally {
    await pool.end();
  }
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'setup-code':
      return setupCode(rest);
    case 'reset-admin':
      return resetAdminCmd();
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return 0;
    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
