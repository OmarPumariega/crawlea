import ModuleTabs from "@/components/app/ModuleTabs";

// Barra superior común a todos los módulos: pestañas a la izquierda y el
// historial (si lo tiene) a la derecha. El Analizador revisa una página al
// detalle; Competidores compara la web del proyecto con la de sus competidores.
export default async function AnalizadorLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const base = `/app/proyectos/${id}/analizador`;
  return (
    <div className="space-y-4">
      <ModuleTabs
        tabs={[
          { href: base, label: "Analizador de URL", hint: "Revisa una página al detalle" },
          { href: `${base}/competidores`, label: "Competidores", hint: "Tu web frente a la competencia" },
        ]}
      />
      {children}
    </div>
  );
}
