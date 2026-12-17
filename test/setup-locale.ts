// Dates follow the computer's region (src/ui/locale.ts); tests use one fixed locale so they read the same on every machine.
import { setLocaleForTests } from '../src/ui/locale';
setLocaleForTests('en-GB');
