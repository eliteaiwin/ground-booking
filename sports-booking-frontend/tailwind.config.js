/** @type {import('tailwindcss').Config} */
export default {
    darkMode: ["selector", '[data-theme="dark"]'],
    content: ["./index.html", "./src/**/*.{ts,tsx,js,jsx}"],
  theme: {
  	extend: {
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		},
  		colors: {
  			'bg': 'rgb(var(--bg) / <alpha-value>)',
  			'surface': 'rgb(var(--surface) / <alpha-value>)',
  			'surface-2': 'rgb(var(--surface-2) / <alpha-value>)',
  			'border': 'rgb(var(--border) / <alpha-value>)',
  			'text': 'rgb(var(--text) / <alpha-value>)',
  			'muted': 'rgb(var(--muted) / <alpha-value>)',
  			'primary': 'rgb(var(--primary) / <alpha-value>)',
  			'on-primary': 'rgb(var(--on-primary) / <alpha-value>)',
  			'primary-fill': 'rgb(var(--primary-fill) / <alpha-value>)',
  			'hero': 'rgb(var(--hero) / <alpha-value>)',
  			'on-hero': 'rgb(var(--on-hero) / <alpha-value>)',
  			'accent': 'rgb(var(--accent) / <alpha-value>)',
  			'on-accent': 'rgb(var(--on-accent) / <alpha-value>)',
  			'warning': 'rgb(var(--warning) / <alpha-value>)',
  			'on-warning': 'rgb(var(--on-warning) / <alpha-value>)',
  			'warning-soft': 'rgb(var(--warning-soft) / <alpha-value>)',
  			'danger': 'rgb(var(--danger) / <alpha-value>)',
  			'on-danger': 'rgb(var(--on-danger) / <alpha-value>)',
  			'danger-soft': 'rgb(var(--danger-soft) / <alpha-value>)',
  			'success-soft': 'rgb(var(--success-soft) / <alpha-value>)',
  			'disabled-bg': 'rgb(var(--disabled-bg) / <alpha-value>)',
  			'disabled-text': 'rgb(var(--disabled-text) / <alpha-value>)',
  			'scrim': 'rgb(var(--scrim) / <alpha-value>)',
  		},
  		fontFamily: {
  			sans: ['Inter', 'system-ui', 'sans-serif'],
  			display: ['"Space Grotesk"', 'Inter', 'sans-serif']
  		},
  		boxShadow: {
  			soft: '0 1px 2px rgb(var(--scrim) / 0.04), 0 4px 16px rgb(var(--scrim) / 0.06)',
  			lift: '0 8px 24px rgb(var(--scrim) / 0.08)'
  		}
  	}
  },
  plugins: [import("tailwindcss-animate")],
}

