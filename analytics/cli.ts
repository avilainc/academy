import { openStore } from './store.ts';

// Administração local: projetos, clientes de coleta e exclusão de perfis.
const usage = `Uso:
  node analytics/cli.ts project:create <id> <nome> [fuso IANA]
  node analytics/cli.ts client:create <projeto> browser <nome> <origem> [origem...]
  node analytics/cli.ts client:create <projeto> server <nome>
  node analytics/cli.ts profile:delete <projeto> <profileId>`;

const [command, ...args] = process.argv.slice(2);
const store = openStore(process.env.ANALYTICS_DATA_DIRECTORY ?? './data');
try {
  if (command === 'project:create' && args.length >= 2) {
    store.createProject(args[0], args[1], args[2]);
    console.log('Projeto criado: ' + args[0]);
  } else if (command === 'client:create' && args.length >= 3 && (args[1] === 'browser' || args[1] === 'server')) {
    if (args[1] === 'browser' && args.length < 4) throw new Error('informe ao menos uma origem permitida');
    const created = store.createClient(args[0], args[2], args[1], args.slice(3));
    console.log('Cliente: ' + created.id);
    // O segredo só é exibido nesta saída; o banco guarda apenas o hash.
    if (created.secret) console.log('Segredo (guarde agora, não será exibido novamente): ' + created.secret);
  } else if (command === 'profile:delete' && args.length === 2) {
    console.log(store.deleteProfile(args[0], args[1]));
  } else {
    console.log(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  store.close();
}
