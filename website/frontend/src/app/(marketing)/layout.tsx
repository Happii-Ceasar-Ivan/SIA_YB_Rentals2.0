import { CarSprite } from "@/components/site/CarSprite";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteGantry } from "@/components/site/SiteGantry";

export default function MarketingLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="site-frame">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <CarSprite />
      <SiteGantry />
      <main id="main">{children}</main>
      <SiteFooter />
    </div>
  );
}
