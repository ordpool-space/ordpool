import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

import { CodeLanguage, formatCode } from './format-code';

/** The highlighter's name for a content type the preview service calls code. */
function languageOf(contentType: string): CodeLanguage | 'yaml' {
  if (contentType.startsWith('text/css')) return 'css';
  if (contentType.startsWith('application/yaml')) return 'yaml';
  // text/javascript, application/javascript, application/x-javascript
  return 'javascript';
}

/** One list per language: the highlight directive fails when its list changes and its text does not. */
const ONLY = { javascript: ['javascript'], css: ['css'], yaml: ['yaml'] };

@Component({
  selector: 'app-code-viewer',
  templateUrl: './code-viewer.component.html',
  styleUrls: ['./code-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class CodeViewerComponent {

  public formatedText = '';
  /** What the highlighter reads the text as; a guess of its own would take minified CSS for YAML. */
  public languages: string[] = ONLY.yaml;

  // css: https://ordpool.space/tx/73eb12c506adaf02e219229b1c800ea1caa70c86a981e8fdb9e231237957224fi0
  // js: https://ordpool.space/tx/6dc2c16a74dedcae46300b2058ebadc7ca78aea78236459662375c8d7d9804db
  @Input()
  public set textAndContentType(t: { text: string, contentType: string | undefined } | undefined) {
    const text = t?.text || '';
    if (!t?.contentType) {
      this.formatedText = text;
      return;
    }
    const language = languageOf(t.contentType);
    this.languages = ONLY[language];
    this.formatedText = language === 'yaml' ? text : formatCode(text, language);
  }
}
