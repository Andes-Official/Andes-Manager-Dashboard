import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL &&
      !path.extname(specifier)
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const withJs = path.resolve(parentDir, `${specifier}.js`);
      if (existsSync(withJs)) {
        return { url: pathToFileURL(withJs).href, shortCircuit: true };
      }
      const indexJs = path.resolve(parentDir, specifier, 'index.js');
      if (existsSync(indexJs)) {
        return { url: pathToFileURL(indexJs).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});
