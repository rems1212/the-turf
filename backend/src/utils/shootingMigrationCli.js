export const parseMigrationFlags = (args) => {
  const unique = [...new Set(args)];
  if (unique.length !== args.length) {
    throw new Error('Invalid migration flags: duplicate flags are not allowed.');
  }
  if (args.some((arg) => arg !== '--dry-run' && arg !== '--confirm')) {
    throw new Error('Invalid migration flags. Use --dry-run or --confirm.');
  }
  if (args.includes('--dry-run') && args.includes('--confirm')) {
    throw new Error('Contradictory migration flags: --dry-run and --confirm cannot be combined.');
  }
  return args.includes('--confirm') ? 'execute' : 'dry-run';
};

export const validateCliConfirmedExecutionDisabled = () => {
  throw new Error(
    'CLI --confirm is disabled. Confirmed shooting migrations require direct programmatic invocation against an explicitly isolated MongoMemoryServer test database.'
  );
};
