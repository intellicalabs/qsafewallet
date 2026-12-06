import type { CSSProperties, ReactNode } from "react";

/* The body of the "How your wallet stays quantum safe" sheet: how long a key is exposed,
   and why the wallet is safe before the network upgrades. Static attributes are the still frame. */

function Bar({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 400 14" preserveAspectRatio="none" aria-hidden="true">
      {children}
    </svg>
  );
}

const Now = () => <rect className="ig-now" x="2" y="0" width="2" height="14" fill="#1b1915" />;

export function ExposureTimeline() {
  const ticks = Array.from({ length: 12 }, (_, i) => (
    <rect key={i} className={`ig-tick ${i === 4 ? "on" : ""}`} style={{ "--d": `${(i * 0.75).toFixed(2)}s` } as CSSProperties} x={8 + i * 33} y="1" width="4" height="12" fill="#26503a" />
  ));
  return (
    <figure className="ig ig-bars">
      <h3>How long a key is exposed</h3>
      <div className="ig-r">
        <span>A usual wallet: one key, exposed for years</span>
        <Bar>
          <rect x="0" y="6" width="400" height="2" fill="#e2d9c9" />
          <rect className="ig-grow" x="0" y="2" width="400" height="10" fill="#4a453c" />
        </Bar>
      </div>
      <div className="ig-r">
        <span>qsafewallet: each key for about ten seconds</span>
        <Bar>
          <rect x="0" y="6" width="400" height="2" fill="#e2d9c9" />
          {ticks}
        </Bar>
      </div>
      <div className="ig-ax" aria-hidden="true">
        <span>Today</span>
        <span>Years later</span>
      </div>
      <figcaption>A key is retired right after it is used, so there is nothing left to attack.</figcaption>
    </figure>
  );
}

export function NowLater() {
  const dash = Array.from({ length: 16 }, (_, i) => i * 16).map((x) => <rect key={x} x={x} y="5" width="9" height="4" fill="#4a453c" opacity=".45" />);
  return (
    <figure className="ig ig-bars">
      <h3>Quantum safe now, chain later</h3>
      <div className="ig-r">
        <span>Your funds: safe today</span>
        <Bar>
          <rect x="0" y="2" width="400" height="10" fill="#26503a" />
          <Now />
        </Bar>
      </div>
      <div className="ig-r">
        <span>The network: upgrades later</span>
        <Bar>
          {dash}
          <rect x="258" y="0" width="2" height="14" fill="#4a453c" />
          <rect x="266" y="2" width="134" height="10" fill="#26503a" />
          <Now />
        </Bar>
      </div>
      <div className="ig-ax" aria-hidden="true">
        <span>Now</span>
        <span>Later</span>
      </div>
      <figcaption>You do not wait for the network. When it upgrades, nothing needs to move.</figcaption>
    </figure>
  );
}
