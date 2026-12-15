import { useRef } from 'react';
import { Camera, Image as ImageIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { Button } from './ui/button';

/** Asks whether to take a new photo with the camera or pick one from the gallery. */
export function PhotoSourceMenu({ open, onClose, onGallery, onChange }: {
  open: boolean; onClose: () => void; onGallery: () => void;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  const cameraRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={cameraRef} type="file" accept="image/*" capture="user" className="hidden" onChange={onChange} data-testid="photo-camera-input" />
      <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
        <DialogContent className="max-w-xs">
          <DialogHeader><DialogTitle>Profile photo</DialogTitle></DialogHeader>
          <div className="grid gap-2">
            <Button variant="outline" className="justify-start gap-2" data-testid="photo-camera"
              onClick={() => { onClose(); cameraRef.current?.click(); }}><Camera size={16} /> Take photo</Button>
            <Button variant="outline" className="justify-start gap-2" data-testid="photo-gallery"
              onClick={() => { onClose(); onGallery(); }}><ImageIcon size={16} /> Choose from gallery</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
