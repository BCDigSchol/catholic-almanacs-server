import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { ServiceLadderComponent } from './service-ladder.component';

describe('ServiceLadderComponent', () => {
  let component: ServiceLadderComponent;
  let fixture: ComponentFixture<ServiceLadderComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [provideRouter([])],
      imports: [ServiceLadderComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ServiceLadderComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('fills listed years, shades the pale ones and hatches the rest it is told to', () => {
    fixture.componentRef.setInput('years', [1866, 1867, 1868, 1869]);
    fixture.componentRef.setInput('rows', [
      { key: 'mil.wi', label: 'Milwaukee', link: null, kind: 'place', years: [1866, 1867], faint: [1868, 1869] },
      { key: 'gre.wi', label: 'Green Bay', link: null, kind: 'place', years: [1868, 1869], none: [1866, 1867] },
    ]);
    fixture.componentRef.setInput('key', { on: 'Listed', faint: 'Existed', none: 'No such diocese' });
    fixture.detectChanges();
    expect(component.view.map(r => r.cells)).toEqual([['on', 'on', 'faint', 'faint'], ['none', 'none', 'on', 'on']]);
    const key = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.key .legend-item')].map(li => li.textContent!.trim());
    expect(key).toEqual(['Listed', 'Existed', 'No such diocese']);
  });
});
