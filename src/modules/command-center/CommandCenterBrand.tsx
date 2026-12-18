/** Used by sidebar headers to identify this personal fork while retaining upstream attribution below. */
export function CommandCenterBrand() {
  return (
    <div className="vasco-brand">
      <img className="vasco-brand-mark" src="/logo-64.png" alt="" aria-hidden="true" width={30} height={30} />
      <div className="min-w-0">
        <h1 className="truncate">Vasco OS</h1>
        <p lang="zh-Hant">指揮中心</p>
      </div>
    </div>
  );
}
