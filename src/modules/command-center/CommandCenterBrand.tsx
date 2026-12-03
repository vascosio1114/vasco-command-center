/** Used by sidebar headers to identify this personal fork while retaining upstream attribution below. */
export function CommandCenterBrand() {
  return (
    <div className="vasco-brand">
      <span className="vasco-brand-mark" aria-hidden="true">v.</span>
      <div className="min-w-0">
        <h1 className="truncate">Vasco OS</h1>
        <p lang="zh-Hant">指揮中心</p>
      </div>
    </div>
  );
}
