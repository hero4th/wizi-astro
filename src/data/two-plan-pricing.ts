// Cursos que ya no ofrecen Pro Esencial: solo muestran Pro Avanzado y Pro Élite.
// PAA, TOEFL iBT y Piense II conservan sus tres planes.
export const TWO_PLAN_SLUGS = new Set(["sat", "gre", "gmat", "act"]);

// Misma tarjeta en la landing y en la página de precios. Estos cursos son 100 % en vivo:
// no incluyen plataforma digital ni lecciones en video.
export const TWO_PLAN_ADVANCED_FEATURES = [
  "+8 exámenes de simulación",
  "Tutor de IA Integrado",
  "+5,000 preguntas de práctica",
  "Diagnóstico de tu nivel",
  "Plan de estudio personalizado",
  { label: "Clases 1:1 en vivo", note: "5 a 30 h (ajustable según diagnóstico)" },
  "Horarios flexibles adaptables",
];
