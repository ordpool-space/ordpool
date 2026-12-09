import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DigitalArtifact, DigitalArtifactsParserService } from 'ordpool-parser';

import { DigitalArtifactViewerComponent } from './digital-artifact-viewer.component';

/**
 * One sat, several assets, as ordpool's transaction page shows it.
 *
 * Fixture: a real /inscribe reveal (nLockTime 21) from the regtest lane,
 * written by frontend/e2e/regtest/inscribe-mint.e2e.spec.ts in run
 * https://github.com/ordpool-space/ordpool/actions/runs/48246355340 on
 * 2026-12-09 (capturedAt in the file), as electrs serves it. In that run
 * stock ord put the inscription and cat21-ord both cats on sat 5000103276.
 *
 * The page's artifact list is `DigitalArtifactsParserService.parse(tx)`
 * (TransactionComponent.getParsedDigitalArtifacts), each item rendered by
 * DigitalArtifactViewerComponent. This runs that path on the real reveal; the
 * full /tx page needs a backend the regtest lane does not serve.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const captured: { tx: unknown } = require('./fixtures/multi-asset-reveal.regtest.json');

function kindRendered(artifact: DigitalArtifact): string[] {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ declarations: [DigitalArtifactViewerComponent], schemas: [NO_ERRORS_SCHEMA] });
  const fixture = TestBed.createComponent(DigitalArtifactViewerComponent);
  fixture.componentInstance.digitalArtifact = artifact;
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return Array.from(root.children).map((el) => el.tagName.toLowerCase());
}

describe('the transaction page on a reveal that inscribes and mints a cat (multi-asset sat)', () => {
  const artifacts = DigitalArtifactsParserService.parse(captured.tx as never);

  it('lists the inscription and the cat', () => {
    expect(artifacts.map((a) => a.type).sort()).toEqual(['Cat21', 'Inscription'].sort());
  });

  it('renders each with its own viewer: the cat viewer and the inscription viewer', () => {
    expect(artifacts.map(kindRendered).flat().sort()).toEqual(['app-cat21-viewer', 'app-inscription-viewer']);
  });
});
