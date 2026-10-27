import {
  rainState, setRainEnabled, setRainIntensity, RAIN_DEFAULTS,
} from './rain';

// TEMPORARY - rain test controls.
//
// Same scaffolding as the day and cloud panels: it renders into the shared
// sidebar and exposes the two things worth judging while building the weather -
// whether it is on, and how hard it is coming down. The readout carries the live
// streak count and the impact rate, because the interesting question is not
// "is it raining" but "is the sea taking every drop it should".

let enabledBox: HTMLInputElement;
let intensityInput: HTMLInputElement;
let statText: HTMLElement;
let intensityText: HTMLElement;

export function initRainSlider(panel: HTMLElement): void {
  panel.innerHTML = `
    <div class="head"><span>rain</span><span class="stat"></span></div>
    <div class="row">
      <input type="checkbox" checked><label>on</label>
      <span style="flex:1"></span><span class="dim"></span>
    </div>
    <div class="row"><label>int</label><input type="range" min="0" max="100" step="1" value="${Math.round(RAIN_DEFAULTS.intensity * 100)}"><span class="dim"></span></div>
    <div class="row"><button class="reset">reset to default</button></div>
  `;

  statText = panel.querySelector('.stat') as HTMLElement;
  const boxes = panel.querySelectorAll('input[type=checkbox]');
  enabledBox = boxes[0] as HTMLInputElement;
  intensityInput = panel.querySelector('input[type=range]') as HTMLInputElement;
  const dims = panel.querySelectorAll('.dim');
  intensityText = dims[0] as HTMLElement;

  const setIntensityText = (): void => {
    const s = `${intensityInput.value}%`;
    if (intensityText.textContent !== s) intensityText.textContent = s;
  };

  enabledBox.addEventListener('change', () => {
    setRainEnabled(enabledBox.checked);
  });

  // Dragging the intensity up while the rain is off turns it on: the only thing
  // a person can mean by moving that handle is "show me this much rain".
  intensityInput.addEventListener('input', () => {
    const v = Number(intensityInput.value) / 100;
    setRainIntensity(v);
    if (v > 0 && !enabledBox.checked) {
      enabledBox.checked = true;
      setRainEnabled(true);
    }
    setIntensityText();
  });

  setIntensityText();

  const resetButton = panel.querySelector('.reset') as HTMLButtonElement;
  resetButton.addEventListener('click', () => {
    enabledBox.checked = RAIN_DEFAULTS.enabled;
    intensityInput.value = String(Math.round(RAIN_DEFAULTS.intensity * 100));
    setRainEnabled(RAIN_DEFAULTS.enabled);
    setRainIntensity(RAIN_DEFAULTS.intensity);
    setIntensityText();
  });
}

/**
 * Mirror live state onto the panel. Called from the frame loop.
 *
 * The handles are not echoed back from the eased level: while the rain fades in
 * or out that would make the slider crawl on its own and fight the person
 * dragging it.
 */
export function syncRainSlider(): void {
  if (!statText) return;
  const level = Math.round(rainState.level * 100);
  const state = rainState.enabled ? `${level}%` : 'off';
  const stat = `${state} · ${rainState.streaks}d · ${rainState.impacts}/s`;
  if (statText.textContent !== stat) statText.textContent = stat;
  void intensityText;
}
