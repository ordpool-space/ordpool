import { enableProdMode } from '@angular/core';
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';

import { AppModule } from './app/app.module';
import { environment } from './environments/environment';
import { withChunkRetry } from './app/shared/ordpool-chunk-retry';

// HACK -- Ordpool: the bundler's own function behind every import(); it is set before the first route loads.
declare let __webpack_chunk_load__: Parameters<typeof withChunkRetry>[0];
__webpack_chunk_load__ = withChunkRetry(__webpack_chunk_load__);

if (environment.production) {
  enableProdMode();
}

document.addEventListener('DOMContentLoaded', () => {
  platformBrowserDynamic().bootstrapModule(AppModule)
  .catch(err => console.error(err));
});
