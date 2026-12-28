import { chooseFrames } from './cube-frames';
import { Candidate } from './cube-faces';
import { livePage } from './cube-face-detail';
import { DigitalArtifactsParserService, DigitalArtifactType, ParsedInscription } from 'ordpool-parser';
const withRunestone = require('./fixtures/tx-inscription-with-runestone.json');

/** Which cubes open a live page: near, seen from its side, the open one first, no more than allowed. */
describe('cube frames: choosing the pages', () => {
  const at = (id: string, share: number): Candidate => ({ id, share, weight: share, box: { x: 0, y: 0, z: 0, edge: 2 } });
  const page = (id: string) => `/preview/${id}i0`;
  const ids = (list: Array<{ id: string }>) => list.map((f) => f.id);
  const none = new Set<string>();

  it('opens the most prominent cubes that have a page, up to the limit', () => {
    const ranked = [at('a', 0.9), at('plain', 0.8), at('b', 0.7), at('c', 0.6)];
    const pageOf = (id: string) => (id === 'plain' ? null : page(id));
    expect(chooseFrames(ranked, pageOf, 10, none, 2)).toEqual([
      { id: 'a', box: ranked[0].box, page: '/preview/ai0' },
      { id: 'b', box: ranked[2].box, page: '/preview/bi0' },
    ]);
    expect(chooseFrames(ranked, pageOf, 10, none, 0)).toEqual([]);
  });

  it('leaves out a cube that is far, or seen from beside or behind the page', () => {
    expect(ids(chooseFrames([at('far', 0.29), at('near', 0.31)], page, 10, none, 2))).toEqual(['near']);
    // The page stands on the side at z = 2.
    expect(chooseFrames([at('a', 0.9)], page, 2, none, 2)).toEqual([]);
    expect(ids(chooseFrames([at('a', 0.9)], page, 2.1, none, 2))).toEqual(['a']);
  });

  it('keeps an open page a little farther out, and before a newcomer', () => {
    expect(ids(chooseFrames([at('new', 0.9), at('open', 0.25)], page, 10, new Set(['open']), 1))).toEqual(['open']);
    expect(ids(chooseFrames([at('new', 0.9), at('open', 0.2)], page, 10, new Set(['open']), 1))).toEqual(['new']);
  });

  it('opens the cube pointed at from afar and before every other, but not one of a few pixels or seen from behind', () => {
    const ranked = [at('near', 0.9), at('open', 0.5), at('pointed', 0.05)];
    expect(ids(chooseFrames(ranked, page, 10, new Set(['open']), 1, 'pointed'))).toEqual(['pointed']);
    expect(ids(chooseFrames(ranked, page, 10, new Set(['open']), 2, 'pointed'))).toEqual(['pointed', 'open']);
    expect(ids(chooseFrames([at('pointed', 0.031), at('other', 0.05)], page, 10, none, 2, 'pointed'))).toEqual(['pointed']);
    expect(chooseFrames([at('pointed', 0.029)], page, 10, none, 2, 'pointed')).toEqual([]);
    expect(chooseFrames([at('pointed', 0.05)], page, 2, none, 2, 'pointed')).toEqual([]);
    expect(chooseFrames([at('pointed', 0.05)], page, 10, none, 0, 'pointed')).toEqual([]);
  });
});

describe('the live page of an artifact', () => {
  const list = DigitalArtifactsParserService.parse(withRunestone);
  const inscription = list.find((a) => a.type === DigitalArtifactType.Inscription) as ParsedInscription;

  it('is the preview route of an inscription the viewer frames too', () => {
    expect(livePage(inscription)).toBe('/preview/c4378d80eab42b3a33cb0c40c5a769853002b92d626d0256f67cb1afc20b2616i0');
    expect(livePage({ ...inscription, contentType: 'text/plain' } as ParsedInscription)).toBeNull();
  });

  it('is none for any other artifact', () => {
    expect(list.map((a) => a.type)).toContain(DigitalArtifactType.Runestone);
    expect(livePage(list.find((a) => a.type === DigitalArtifactType.Runestone)!)).toBeNull();
  });
});
