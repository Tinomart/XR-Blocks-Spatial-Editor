import {isPhoneCompanionRoute} from './phone/PhoneProtocol';

let bootStarted = false;

async function start(): Promise<void> {
  if (bootStarted) return;
  bootStarted = true;

  if (isPhoneCompanionRoute()) {
    const {mountPhoneCompanionPage} = await import('./phone/PhoneCompanionPage');
    mountPhoneCompanionPage();
    return;
  }

  const [xb, {SpatialEditorApp}] = await Promise.all([
    import('xrblocks'),
    import('./editor/SpatialEditorApp'),
  ]);

  const options = new xb.Options();
  options.setAppTitle('XR Blocks Spatial Studio');
  options.setAppDescription(
    'Create, load from separate URLs, transform startup objects, and run XR Blocks apps in Edit & Play modes.'
  );
  options.enableReticles();
  options.enableHands();
  options.hands.visualization = false;
  options.enableXRTransitions();
  options.foveationLevel = 0.7;
  options.xrButton.showEnterSimulatorButton = true;

  const editorApp = new SpatialEditorApp();
  xb.add(editorApp);
  await xb.init(options);
  await editorApp.bootInitialApp();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void start(), {
    once: true,
  });
} else {
  void start();
}
