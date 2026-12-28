import { Camera, LoaderCircle } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

const EVERY_MS = 150;
/** Enough to read a ticket at arm's length, and quick on old phones. */
const WIDTH = 640;

const PROBLEMS = {
  NotAllowedError: 'The browser may not use the camera. Allow it in the address bar, then try again.',
  NotFoundError: 'This device has no camera.',
  NotReadableError: 'Another program is using the camera. Close it, then try again.',
};

/** @returns {Promise<MediaStream>} The back camera, if there is one. */
function openCamera() {
  // Browsers hide the camera from pages that are not secure.
  if (!navigator.mediaDevices) throw new Error('INSECURE');
  return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } });
}

/**
 * Reads QR codes with the camera. Pictures never leave the device.
 * @param {{ onCode: (code: string) => void }} props Called for every picture with a code in it.
 */
export default function CameraScanner({ onCode }) {
  const video = useRef(null);
  const box = useRef(null);
  const [wanted, setWanted] = useState(false);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState('');
  const found = useEffectEvent(onCode);

  useEffect(() => {
    if (!wanted) return undefined;
    let stopped = false;
    let stream;
    let timer;
    const turnOff = () => stream?.getTracks().forEach((track) => track.stop());

    async function run() {
      // Loaded only now: nobody else needs the decoder.
      const [{ default: readQr }] = await Promise.all([
        import('jsqr'),
        Promise.resolve()
          .then(openCamera)
          .then((opened) => {
            stream = opened;
            // Stopped while the browser was still asking for permission.
            if (stopped) turnOff();
          }),
      ]);
      if (stopped) return;
      // On a phone it opens below the edge of the screen.
      box.current.scrollIntoView({ block: 'nearest' });
      video.current.srcObject = stream;
      await video.current.play();
      if (stopped) return;
      setRunning(true);

      const canvas = document.createElement('canvas');
      const picture = canvas.getContext('2d', { willReadFrequently: true });
      const look = () => {
        const { videoWidth, videoHeight } = video.current;
        if (videoWidth > 0) {
          canvas.width = Math.min(WIDTH, videoWidth);
          canvas.height = Math.round((canvas.width * videoHeight) / videoWidth);
          picture.drawImage(video.current, 0, 0, canvas.width, canvas.height);
          const { data, width, height } = picture.getImageData(0, 0, canvas.width, canvas.height);
          const code = readQr(data, width, height, { inversionAttempts: 'dontInvert' })?.data;
          if (code) found(code);
        }
        timer = setTimeout(look, EVERY_MS);
      };
      look();
    }
    run().catch((error) => {
      if (stopped) return;
      setWanted(false);
      setProblem(
        error.message === 'INSECURE'
          ? 'The camera only works on a secure address (https) or on localhost. Type the code instead.'
          : (PROBLEMS[error.name] ?? 'The camera did not start. Try again, or type the code.'),
      );
    });

    return () => {
      stopped = true;
      clearTimeout(timer);
      turnOff();
      setRunning(false);
    };
  }, [wanted]);

  return (
    <div ref={box} className="scroll-mb-4">
      {wanted && (
        <video
          ref={video}
          muted
          playsInline
          aria-label="Camera picture"
          className="mb-3 aspect-4/3 w-full rounded-lg bg-panel object-cover"
        />
      )}
      {wanted ? (
        <Button variant="outline" size="lg" className="w-full" onClick={() => setWanted(false)}>
          {!running && <LoaderCircle className="animate-spin" />}
          Stop the camera
        </Button>
      ) : (
        <Button
          size="lg"
          className="w-full"
          onClick={() => {
            setProblem('');
            setWanted(true);
          }}
        >
          <Camera />
          Scan with the camera
        </Button>
      )}
      {problem && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
