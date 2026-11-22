export const plannotatorTheme = String.raw`
.aglit-plannotator {
  color: #171717;
}

.aglit-plannotator .bg-background,
.aglit-plannotator .bg-card {
  background-color: #fff;
}

.aglit-plannotator .bg-muted\/10,
.aglit-plannotator .bg-muted\/40,
.aglit-plannotator .bg-muted\/50,
.aglit-plannotator .bg-muted\/\[0\.06\],
.aglit-plannotator .bg-muted\/\[0\.07\],
.aglit-plannotator .bg-primary\/10,
.aglit-plannotator .hover\:bg-muted\/50:hover,
.aglit-plannotator .hover\:bg-muted\/40:hover {
  background-color: #f5f5f5;
}

.aglit-plannotator .bg-primary { background-color: #171717; }
.aglit-plannotator .text-primary-foreground { color: #fff; }
.aglit-plannotator .text-foreground,
.aglit-plannotator .text-primary { color: #171717; }
.aglit-plannotator .text-foreground\/70,
.aglit-plannotator .text-muted-foreground,
.aglit-plannotator [class*="text-muted-foreground/"] { color: #525252; }
.aglit-plannotator .border-border,
.aglit-plannotator .border-border\/40,
.aglit-plannotator .border-border\/50 { border-color: #dedede; }

.aglit-plannotator .inline-code,
.aglit-plannotator .inline-code-block {
  border-radius: 0.25rem;
  background-color: #f5f5f5;
  padding: 0.125rem 0.25rem;
}

.aglit-plannotator .inline-code-block {
  overflow-x: auto;
  padding: 0.75rem;
}
`;
