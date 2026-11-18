import { useState } from 'react';
import { ChevronLeft, ChevronRight, Keyboard, LockKeyhole, Minimize2, UnlockKeyhole } from 'lucide-react';
import { MobileDraggableActionRail } from '@aglit-ai/runtime-ui/homepage-demo';
import { HomeSharedDesktop, HomeStreamComposer } from './HomeSharedDesktop';
import { tourEmployees } from './homepageTourFixtures';

const devices = tourEmployees.flatMap(employee => employee.devices
  .filter(device => device.kind === 'laptop' || device.deviceId === 'maya-iphone')
  .map(device => ({ employee, device })));

type Target = (typeof devices)[number];

export function HomePhoneComputerDemo({ onBack }: { onBack: () => void }) {
  const [target, setTarget] = useState<Target | null>(null);
  const [controlling, setControlling] = useState(false);
  const [typing, setTyping] = useState(false);
  const [proof, setProof] = useState(false);

  function open(next: Target | null) {
    setTarget(next);
    setControlling(false);
    setTyping(false);
    setProof(false);
  }

  return (
    <div className="tour-phone-computer" data-view={target ? 'stream' : 'devices'}>
      <header className="home-tour-phone-title">
        <button type="button" aria-label={target ? 'Back to employees' : 'Back to notifications'} onClick={target ? () => open(null) : onBack}><ChevronLeft size={20} /></button>
        <strong>{target?.device.displayName ?? 'Employees'}</strong>
      </header>
      {target ? (
        <div className="tour-phone-computer-live">
          <div className="tour-phone-computer-stream">
            <HomeSharedDesktop platform={target.device.deviceId === 'jules-windows' ? 'windows' : 'mac'}
              humanControls={controlling} showComposer={false} employeeName={target.employee.name}>
              <div className="tour-phone-computer-sample">
                <strong>{proof ? 'Checkout passed' : target.device.kind === 'phone' ? 'Mobile preview' : 'Release preview'}</strong>
                {proof ? <span>Desktop and mobile checks passed.</span> : <button type="button" disabled={!controlling} onClick={() => setProof(true)}>Open proof</button>}
              </div>
            </HomeSharedDesktop>
          </div>
          {typing && <HomeStreamComposer employeeName={target.employee.name} />}
          <p role="status">{controlling ? 'You have control' : `${target.employee.name} has control`}</p>
          <MobileDraggableActionRail fullscreen>
            <button type="button" aria-label="Collapse stream" onClick={() => open(null)}><Minimize2 size={17} /></button>
            <button type="button" aria-label="Type" aria-pressed={typing} onClick={() => setTyping(value => !value)}><Keyboard size={17} /></button>
            <button type="button" aria-label={controlling ? 'Return control' : 'Take control'} aria-pressed={controlling} onClick={() => setControlling(value => !value)}>
              {controlling ? <UnlockKeyhole size={17} /> : <LockKeyhole size={17} />}
            </button>
          </MobileDraggableActionRail>
        </div>
      ) : (
        <div className="tour-phone-computer-list">
          {([['This Phone', 'phone'], ['Remote computers', 'laptop']] as const).map(([label, kind]) => (
            <div key={label} className="tour-phone-computer-group" role="group" aria-label={label}>
              <p>{label}</p>
              {devices.filter(row => row.device.kind === kind).map(row => (
                <button key={row.device.deviceId} type="button" className="tour-phone-computer-card" onClick={() => open(row)}>
                  <span className="tour-phone-computer-thumb" data-preview={row.device.deviceId} aria-hidden="true" />
                  <span><strong>{row.employee.name}</strong><small>{row.device.displayName}</small></span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
