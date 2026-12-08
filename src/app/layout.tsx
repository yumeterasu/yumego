import type { Metadata, Viewport } from "next";
import { Zen_Maru_Gothic, M_PLUS_Rounded_1c } from "next/font/google";
import "./globals.css";
import RegisterServiceWorker from "./register-sw";
import VersionWatcher from "./version-watcher";
import SkyBackdrop from "@/components/SkyBackdrop";

// 丸ゴシック (rounded gothic) -- the typeface most Japanese kindergarten
// sites use. Japanese glyphs come as unicode-range slices, so only the
// characters a page actually shows get downloaded; preload is off for
// the same reason (there is no single file worth preloading).
const maru = Zen_Maru_Gothic({
  variable: "--font-maru",
  weight: ["400", "500", "700"],
  subsets: ["latin"],
  preload: false,
});

const rounded = M_PLUS_Rounded_1c({
  variable: "--font-rounded",
  weight: ["400", "700"],
  subsets: ["latin"],
  preload: false,
});

export const metadata: Metadata = {
  title: "Yumego",
  description: "出席チェックアプリ",
  robots: { index: false, follow: false },
  manifest: "/manifest.json",
  icons: {
    icon: "/icon-192.png",
    apple: "/icon-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#3a9fdb",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="ja"
      className={`${maru.variable} ${rounded.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <RegisterServiceWorker />
        <VersionWatcher />
        <SkyBackdrop />
        {children}
      </body>
    </html>
  );
}
