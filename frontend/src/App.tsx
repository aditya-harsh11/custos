import { Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import { RequireAuth, RequireRole } from "./auth/guards";
import { Layout } from "./components/Layout";
import Compare from "./pages/Compare";
import Dashboard from "./pages/Dashboard";
import Decision from "./pages/Decision";
import Login from "./pages/Login";
import NewRun from "./pages/NewRun";
import NotFound from "./pages/NotFound";
import Report from "./pages/Report";
import Transcript from "./pages/Transcript";

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route index element={<Dashboard />} />
          <Route
            path="chatbots/new"
            element={
              <RequireRole role="reviewer">
                <NewRun />
              </RequireRole>
            }
          />
          <Route
            path="chatbots/:chatbotId/runs/new"
            element={
              <RequireRole role="reviewer">
                <NewRun />
              </RequireRole>
            }
          />
          <Route path="chatbots/:chatbotId/decision" element={<Decision />} />
          <Route path="runs/:runId" element={<Report />} />
          <Route path="runs/:beforeId/compare/:afterId" element={<Compare />} />
          <Route path="attacks/:attackId" element={<Transcript />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </AuthProvider>
  );
}
