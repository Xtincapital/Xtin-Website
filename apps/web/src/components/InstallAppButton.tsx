import { useEffect, useState } from 'react';
import { Smartphone, Share, PlusSquare, MoreVertical } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import {
  canPromptInstall,
  isIOS,
  isStandalone,
  promptInstall,
  subscribeInstallPrompt,
} from '../lib/installPrompt';

// "Install the app": puts Xtin Capital on the phone's home screen with its own
// icon, opening full screen without the browser bars. On Android/Chrome it opens
// the browser's install dialog; on iPhone (no such dialog) it shows the steps.
// Hidden once the site is already running as the installed app.
export default function InstallAppButton({ className = '' }: { className?: string }) {
  const [standalone] = useState(isStandalone);
  const [canPrompt, setCanPrompt] = useState(canPromptInstall);
  const [showSteps, setShowSteps] = useState(false);

  useEffect(() => subscribeInstallPrompt(() => setCanPrompt(canPromptInstall())), []);

  if (standalone) return null;

  const onClick = async () => {
    if (canPrompt) {
      await promptInstall();
      return;
    }
    setShowSteps(true);
  };

  const ios = isIOS();

  return (
    <>
      <button type="button" onClick={onClick} className={className}>
        <Smartphone className="h-4 w-4" aria-hidden="true" />
        Install the app
      </button>

      <Dialog open={showSteps} onOpenChange={setShowSteps}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Add Xtin Capital to your home screen</DialogTitle>
            <DialogDescription>
              It opens like an app, full screen, with its own icon.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-3">
            <img
              src="/icons/icon-192.png"
              alt=""
              className="h-14 w-14 rounded-2xl border border-gray-200 shadow-sm dark:border-slate-700"
            />
            <div>
              <p className="font-semibold text-gray-900 dark:text-slate-100">Xtin Capital</p>
              <p className="text-xs text-gray-500 dark:text-slate-400">www.xtincapital.com</p>
            </div>
          </div>
          {ios ? (
            <ol className="space-y-3 text-sm text-gray-700 dark:text-slate-300">
              <li className="flex items-start gap-2">
                <span className="font-semibold">1.</span>
                <span>
                  Open this page in <strong>Safari</strong> and tap the Share button{' '}
                  <Share className="inline h-4 w-4 align-text-bottom text-blue-500" aria-label="Share" />{' '}
                  at the bottom of the screen.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-semibold">2.</span>
                <span>
                  Scroll down and tap <strong>Add to Home Screen</strong>{' '}
                  <PlusSquare className="inline h-4 w-4 align-text-bottom" aria-hidden="true" />.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-semibold">3.</span>
                <span>Tap <strong>Add</strong>. The Xtin Capital icon appears on your home screen.</span>
              </li>
            </ol>
          ) : (
            <ol className="space-y-3 text-sm text-gray-700 dark:text-slate-300">
              <li className="flex items-start gap-2">
                <span className="font-semibold">1.</span>
                <span>
                  Open this page in <strong>Chrome</strong> and tap the menu{' '}
                  <MoreVertical className="inline h-4 w-4 align-text-bottom" aria-label="menu" />{' '}
                  at the top right.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-semibold">2.</span>
                <span>
                  Tap <strong>Add to Home screen</strong> (or <strong>Install app</strong>).
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-semibold">3.</span>
                <span>Tap <strong>Install</strong>. The Xtin Capital icon appears on your home screen.</span>
              </li>
            </ol>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
