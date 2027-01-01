// KID-2646: the invite QR picture, shared by the family-tab contact block and
// the invite-outcome banner. It is a server-generated SVG data-URL of the
// activation deep link — `next/image` cannot optimize data URLs, hence the
// one `<img>` here (lint-disabled at the single place it is used).

export default function InviteQrImage({
  src,
  size = 160,
  alt,
  testId,
  style,
}: {
  src: string;
  size?: number;
  alt: string;
  testId?: string;
  style?: React.CSSProperties;
}) {
  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={src}
      width={size}
      height={size}
      alt={alt}
      data-testid={testId}
      style={{ display: "block", background: "#ffffff", border: "1px solid var(--color-border)", ...style }}
    />
  );
}
