import {
  DigitalArtifact,
  DigitalArtifactType,
  ParsedAtomical,
  ParsedCat21,
  ParsedCounterparty,
  ParsedInscription,
  ParsedLabitbu,
  ParsedRunestone,
  ParsedStamp,
} from 'ordpool-parser';
import { ArtifactArt } from './cube-face-painter';

/** How much text an artifact face draws at most; the face holds less. */
const MAX_TEXT = 600;

/** Loads an image from a data URI; null when the browser cannot decode it (a broken or unsupported file). */
function loadImage(src: string, pixelated = false): Promise<ArtifactArt | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img.naturalWidth > 0
      ? { kind: 'image', image: img, width: img.naturalWidth, height: img.naturalHeight, pixelated }
      // An SVG without intrinsic size: drawn as a square.
      : { kind: 'image', image: img, width: 1, height: 1, pixelated });
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function isImage(contentType: string | undefined): boolean {
  return !!contentType && /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)/i.test(contentType);
}

function isText(contentType: string | undefined): boolean {
  return !!contentType && /^(text\/plain|application\/json|text\/markdown)/i.test(contentType);
}

/** What a content-carrying artifact shows: its image, its text, or its content type. */
async function contentArt(title: string, contentType: string | undefined, dataUri: () => Promise<string> | string, text: () => Promise<string> | string, pixelated = false): Promise<ArtifactArt> {
  if (isImage(contentType)) {
    const img = await loadImage(await dataUri(), pixelated);
    if (img) return img;
  }
  if (isText(contentType)) {
    const t = (await text()).slice(0, MAX_TEXT);
    return { kind: 'text', title, text: t };
  }
  // HTML and everything else would need a browser frame of its own: its type stands in.
  return { kind: 'label', title, subtitle: contentType ?? 'no content type' };
}

/**
 * What the artifact face draws for `artifact`. `runeName` resolves a rune
 * id (block:tx) to its spaced name, null when ord does not know it.
 */
export async function artifactArt(artifact: DigitalArtifact, runeName: (block: bigint, tx: number) => Promise<string | null>): Promise<ArtifactArt | null> {
  switch (artifact.type) {
    case DigitalArtifactType.Inscription: {
      const a = artifact as ParsedInscription;
      if (!a.contentType) return { kind: 'label', title: 'Inscription', subtitle: 'delegate' };
      return contentArt('Inscription', a.contentType, () => a.getDataUri(), () => a.getContent());
    }
    case DigitalArtifactType.Cat21: {
      const a = artifact as ParsedCat21;
      const svg = a.getImage();
      return loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, true);
    }
    case DigitalArtifactType.Labitbu: {
      const a = artifact as ParsedLabitbu;
      return loadImage(a.getDataUri(), true);
    }
    case DigitalArtifactType.Stamp:
    case DigitalArtifactType.Src721:
    case DigitalArtifactType.Src101: {
      const a = artifact as ParsedStamp;
      return contentArt(artifact.type === DigitalArtifactType.Stamp ? 'Stamp' : artifact.type.toUpperCase().replace('SRC', 'SRC-'),
        a.contentType, () => a.getDataUri(), () => a.getContent(), true);
    }
    case DigitalArtifactType.Src20: {
      const a = artifact as unknown as { getContent: () => string };
      return { kind: 'text', title: 'SRC-20', text: a.getContent().slice(0, MAX_TEXT) };
    }
    case DigitalArtifactType.Atomical: {
      const a = artifact as ParsedAtomical;
      const file = a.getFiles().find((f) => isImage(f.contentType));
      if (file) {
        const img = await loadImage(file.getDataUri());
        if (img) return img;
      }
      return { kind: 'label', title: 'Atomical', subtitle: a.operation };
    }
    case DigitalArtifactType.Counterparty: {
      const a = artifact as ParsedCounterparty;
      return { kind: 'label', title: 'Counterparty', subtitle: a.messageType.replace(/_/g, ' ') };
    }
    case DigitalArtifactType.Runestone: {
      const a = artifact as ParsedRunestone;
      const etched = a.runestone?.etching?.runeName ?? a.cenotaph?.etching;
      if (etched) return { kind: 'label', title: etched, subtitle: a.cenotaph ? 'cenotaph' : 'etching' };
      const mint = a.runestone?.mint ?? a.cenotaph?.mint;
      if (mint) {
        const name = await runeName(mint.block, mint.tx);
        return { kind: 'label', title: name ?? `${mint.block}:${mint.tx}`, subtitle: a.cenotaph ? 'cenotaph' : 'mint' };
      }
      return { kind: 'label', title: 'Runestone', subtitle: a.cenotaph ? 'cenotaph' : 'transfer' };
    }
    default:
      return null;
  }
}
