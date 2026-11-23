const SYSTEM_VARIABLES = ['PATH', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'WINDIR', 'COMSPEC'];
const TEMP_VARIABLES = ['TMPDIR', 'TEMP', 'TMP'];

/** Document subprocesses only need OS/tool discovery, locale and temporary storage. */
export function cvProcessEnvironment(parent: NodeJS.ProcessEnv, scratchDirectory?: string): NodeJS.ProcessEnv {
  const child: NodeJS.ProcessEnv = {};
  for (const name of SYSTEM_VARIABLES) {
    if (parent[name] !== undefined) child[name] = parent[name];
  }
  for (const name of TEMP_VARIABLES) {
    const directory = scratchDirectory ?? parent[name];
    if (directory !== undefined) child[name] = directory;
  }
  return child;
}
