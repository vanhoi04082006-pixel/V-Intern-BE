import { format } from 'node:util';

/** CLI output uses stdout explicitly; application diagnostics use their configured logger. */
export function writeCliLine(...values:unknown[]){process.stdout.write(format(...values)+'\n');}
