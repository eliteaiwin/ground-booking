/** @type {import('tailwindcss').Config} */
export default {
    darkMode: ["class"],
    content: ["./index.html", "./src/**/*.{ts,tsx,js,jsx}"],
  theme: {
  	extend: {
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		},
  		colors: {
  			green: { 50: '#EEF8F1', 100: '#E3F5EA', 200: '#BFE5CC', 300: '#8FD3A8', 400: '#4CBB7A', 500: '#1FAE5C', 600: '#12A150', 700: '#0E7A3E', 800: '#0F5C30', 900: '#0F3D24', 950: '#0A2818' },
  			gray: { 50: '#F4F6F3', 100: '#EEF1EE', 200: '#E3E8E3', 300: '#CBD3CB', 400: '#7F8A83', 500: '#5F6B64', 600: '#55625A', 700: '#3A463F', 800: '#26312A', 900: '#0F1A14', 950: '#0A120E' },
  			brand: { DEFAULT: '#12A150', dark: '#0E7A3E', deep: '#0F3D24', lime: '#C6F432', soft: '#E3F5EA' },
  			ink: '#0F1A14',
  			muted: '#55625A',
  			line: '#E3E8E3',
  			canvas: '#F4F6F3',
  			wait: '#D97706',
  			danger: '#D92D20'
  		},
  		fontFamily: {
  			sans: ['Inter', 'system-ui', 'sans-serif'],
  			display: ['"Space Grotesk"', 'Inter', 'sans-serif']
  		},
  		boxShadow: {
  			soft: '0 1px 2px rgba(15,26,20,0.04), 0 4px 16px rgba(15,26,20,0.06)',
  			lift: '0 8px 24px rgba(15,26,20,0.08)'
  		}
  	}
  },
  plugins: [import("tailwindcss-animate")],
}

