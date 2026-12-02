import type { Metadata } from "next";
import "./styles.css";
import "./workspace.css";

export const metadata: Metadata = {
  title: "Enterprise File Repository",
  description: "ERP-style internal file repository",
  icons: {
    icon: "/favicon.ico"
  }
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
