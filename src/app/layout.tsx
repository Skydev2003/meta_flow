import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Meta Flow",
  description: "จัดคิวภาพต้นทางและพรอมต์วิดีโอสำหรับ Meta AI",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return <html lang="th"><body>{children}</body></html>;
}
