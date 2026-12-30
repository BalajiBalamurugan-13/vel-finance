function PageHeader({ title, subtitle, eyebrow }) {
  return (
    <div className="mb-5 lg:mb-6">
      {eyebrow && (
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#92A5BD] mb-1">
          {eyebrow}
        </p>
      )}
      <h1 className="text-[24px] sm:text-[29px] font-semibold text-[#F5F7FA] tracking-[-0.03em] leading-tight">
        {title}
      </h1>

      {subtitle && (
        <p className="text-[#C1CCDC] text-xs sm:text-[13px] mt-1">
          {subtitle}
        </p>
      )}
    </div>
  );
}

export default PageHeader;