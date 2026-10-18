/** Mounted once in the root layout so every page — landing, dashboard, new deal, a deal page — shares the same look. */
export function SiteBackground() {
  return (
    <div className="site-bg" aria-hidden>
      <div className="map" />
      <div className="blob b1" />
      <div className="blob b2" />
      <div className="blob b3" />
    </div>
  );
}
