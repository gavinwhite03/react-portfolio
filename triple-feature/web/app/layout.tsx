import type { Metadata, Viewport } from "next";
import { Work_Sans } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";

// Copy: Work Sans
// Headers: Blanka (befonts.com, commercial use allowed). It has no apostrophe, %, & or ★, and its comma is an empty
// glyph, so the range below leaves those out and they fall back to Work Sans.
const blanka = localFont({
  src: "./fonts/blanka-regular.otf",
  variable: "--font-blanka",
  display: "swap",
  declarations: [{ prop: "unicode-range", value: "U+0020-002B, U+002D-007E, U+2013, U+2212" }],
});
const work = Work_Sans({ variable: "--font-work", weight: ["400", "500", "600", "700", "800", "900"], subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Movie Suggestions",
  description: "Three films for tonight, picked from your Letterboxd history.",
};

export const viewport: Viewport = {
  themeColor: "#120205",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${work.variable} ${blanka.variable} h-full`}>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
