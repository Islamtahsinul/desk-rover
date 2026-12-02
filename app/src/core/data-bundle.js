// Build-time data import. ONLY esbuild reads this file (node tests read data/*.json with fs instead).
// esbuild's JSON loader inlines each file into Rover-3D.html, so the app never fetches anything at run time.
// parts.json and tools.json are written later by scripts/basket.mjs: the build.mjs plugin "pip-optional-data" resolves
// "pip-optional-data:<file>" to data/<file> when it exists, and to `export default null` when it does not.
// Import only data/*.json here, never anything from firmware/ or any other folder (build.mjs fails the build if any other input appears).

import design from '../../../data/design.json';
import wiring from '../../../data/wiring.json';
import steps from '../../../data/steps.json';
import bomSpec from '../../../data/bom-spec.json';
import parts from 'pip-optional-data:parts.json';
import tools from 'pip-optional-data:tools.json';

export const RAW_DATA = { design, wiring, steps, bomSpec, parts, tools };
