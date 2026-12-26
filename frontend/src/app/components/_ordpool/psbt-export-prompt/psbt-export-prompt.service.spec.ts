import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { PsbtExportOperation, PsbtExportPromptComponent } from './psbt-export-prompt.component';
import { PsbtExportPromptService } from './psbt-export-prompt.service';

describe('PsbtExportPromptService', () => {

  it('opens the export dialog with the unsigned PSBT and resolves with the pasted signed PSBT', async () => {
    const ref = { componentInstance: {} as { unsigned?: unknown }, result: Promise.resolve('signed-psbt') };
    const modal = { open: jest.fn(() => ref) };
    TestBed.configureTestingModule({
      providers: [
        PsbtExportPromptService,
        { provide: NgbModal, useValue: modal },
      ],
    });

    const service = TestBed.inject(PsbtExportPromptService);
    const unsigned = { base64: 'cHNidP-unsigned', hex: '70736274ff-unsigned' };

    const signed = await firstValueFrom(service.promptForSignedPsbt(unsigned, 'cat21-mint'));

    expect(modal.open).toHaveBeenCalledWith(PsbtExportPromptComponent, expect.objectContaining({ backdrop: 'static' }));
    expect(ref.componentInstance.unsigned).toEqual(unsigned);
    expect(signed).toBe('signed-psbt');
  });

  it('propagates a dismissed dialog as an error (the mint fails, not silently succeeds)', async () => {
    const ref = { componentInstance: {} as { unsigned?: unknown }, result: Promise.reject(new Error('cancelled')) };
    const modal = { open: jest.fn(() => ref) };
    TestBed.configureTestingModule({
      providers: [
        PsbtExportPromptService,
        { provide: NgbModal, useValue: modal },
      ],
    });

    const service = TestBed.inject(PsbtExportPromptService);
    await expect(
      firstValueFrom(service.promptForSignedPsbt({ base64: 'x', hex: 'y' }, 'inscription')),
    ).rejects.toThrow('cancelled');
  });

  // The dialog as the opener fills it, rendered.
  function dialogFor(operation: PsbtExportOperation): { text: string; note: Element | null; fileName: string } {
    TestBed.configureTestingModule({
      declarations: [PsbtExportPromptComponent],
      imports: [FormsModule],
      providers: [{ provide: NgbActiveModal, useValue: {} }],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const fixture = TestBed.createComponent(PsbtExportPromptComponent);
    TestBed.inject(NgbModal).open = jest.fn(() => ({ componentInstance: fixture.componentInstance, result: new Promise(() => undefined) })) as never;
    TestBed.inject(PsbtExportPromptService).promptForSignedPsbt({ base64: 'x', hex: 'y' }, operation).subscribe();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { text: el.textContent ?? '', note: el.querySelector('[data-testid="psbt-export-do-not-broadcast"]'), fileName: fixture.componentInstance.fileName };
  }

  it('the second transaction of an inscription: sign only, and no word of a second one to come', () => {
    expect(dialogFor('inscription-reveal').note?.textContent?.trim()).toBe('Only sign it in your wallet, do not broadcast it there. This page sends both transactions together.');
  });

  it('an inscription: the dialog says to sign only, because the page sends both transactions together', () => {
    const { note, fileName } = dialogFor('inscription');
    expect(note?.textContent?.trim()).toBe('Only sign it in your wallet, do not broadcast it there. This page sends it together with the second transaction, and without that one your inscription is lost.');
    expect(fileName).toBe('inscription-unsigned.psbt');
  });

  it('a cat mint is one transaction: the dialog speaks of no second one', () => {
    const { text, note, fileName } = dialogFor('cat21-mint');
    expect(note).toBeNull();
    expect(text).not.toContain('second transaction');
    expect(fileName).toBe('cat21-mint-unsigned.psbt');
  });
});
