// Agent platforms. Each adapter turns its own hook events into core tracker events
// and knows how to install itself. Add a new platform by adding a folder and listing it here.
import * as claudeCode from './claude-code/adapter.mjs';

export const platforms = [claudeCode];
export const platform = (id) => platforms.find((p) => p.id === id);
