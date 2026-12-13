import Home from "./pages/Home";
import NotFound from "./pages/NotFound";
import ErrorBoundary from "./components/ErrorBoundary";
export default function App() {
  return (
    <ErrorBoundary>
      {window.location.pathname === "/" ? <Home /> : <NotFound />}
    </ErrorBoundary>
  );
}
