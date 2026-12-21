export const meta = { title: "The app's icons", viewport: "laptop", description: "The same orb on a phone's home screen, in an app list, and large." };
const Icon = ({ src, size, radius, name, how }: { src: string; size: number; radius: string; name: string; how: string }) => (
  <figure className="flex flex-col items-center text-center"><div className="grid h-[320px] place-items-center"><img src={src} alt="" width={size} height={size} style={{ borderRadius: radius }} /></div><figcaption><p className="text-[18px] font-semibold">{name}</p><p className="mt-1 text-[15px] text-white/65">{how}</p></figcaption></figure>
);
export default () => (
  <div className="h-screen w-screen bg-[#24262d] px-14 py-12 text-white antialiased">
    <h1 className="text-[32px] font-semibold tracking-tight">The app's icons</h1>
    <p className="mt-2 text-[16px] text-white/65">Conn speaking, drawn by the same code as the orb in the room.</p>
    <div className="mt-20 flex items-end justify-between px-10">
      <Icon src="/icon-512.png" size={300} radius="66px" name="Large" how="The install screen" />
      <Icon src="/apple-touch-icon.png" size={120} radius="27px" name="iPhone" how="On the home screen" />
      <Icon src="/icon-192.png" size={96} radius="50%" name="Android" how="Cut to a circle" />
      <Icon src="/icon-192.png" size={48} radius="11px" name="Small" how="In a list of apps" />
    </div>
  </div>
);
