import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { formatJSON } from 'ordpool-parser';
import { MAX_HIGHLIGHTED } from '../code-viewer/highlight-limit';

// json: https://ordpool.space/tx/49cbc5cbac92cf917dd4539d62720a3e528d17e22ef5fc47070a17ec0d3cf307
@Component({
  selector: 'app-json-viewer',
  templateUrl: './json-viewer.component.html',
  styleUrls: ['./json-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class JsonViewerComponent {

  public formatedText = '';
  /** Whether the text is laid out and coloured, or shown plain for its size. */
  public highlighted = true;

  @Input()
  public set text(text: string | undefined) {

    if (text) {
      this.formatedText = text.length <= MAX_HIGHLIGHTED ? formatJSON(text) : text;
      this.highlighted = this.formatedText.length <= MAX_HIGHLIGHTED;
    } else {
      this.formatedText = '';
    }
  }
}
