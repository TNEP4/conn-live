import { Crop, MINUTE, Page } from "./_shared";

export const meta = { title: "A minute in the room", viewport: "monitor", description: "Four moments in direction B with Conn as a pearl: you speak, Conn passes it on, Alpha speaks while the others work, Neon needs you. The check: can you tell who is doing what in one glance?" };
export default () => (
  <Page title="Who is doing what, in one glance">
    <div className="mt-6 grid grid-cols-2 gap-x-8 gap-y-5">
      {MINUTE.map((m) => (
        <div key={m.title}>
          <p className="mb-2.5 text-[18px] text-foreground/65"><span className="font-semibold text-foreground">{m.title}.</span> {m.say}</p>
          <Crop width={864} height={382} scale={0.41} top={62} look="lit" moment={m} pearl />
        </div>
      ))}
    </div>
  </Page>
);
