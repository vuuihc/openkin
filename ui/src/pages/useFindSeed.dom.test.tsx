// @vitest-environment jsdom
import { useEffect, useState } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { useFindSeed } from "./useFindSeed";

function Probe({ active = true }: { active?: boolean }) {
  const seed = useFindSeed(active);
  const [seen, setSeen] = useState<string[]>([]);
  useEffect(() => {
    if (seed) setSeen((prev) => [...prev, seed]);
  }, [seed]);
  return <div data-testid="seed">{seen.length ? seen.join("|") : "none"}</div>;
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.search}</div>;
}

function Nav() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate("/tasks/t1?find=release%20token")}>
      open the same hit
    </button>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Probe />
      <Nav />
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe("the find seed", () => {
  it("hands the words over and leaves the URL clean", () => {
    renderAt("/tasks/t1?find=release%20token");
    expect(screen.getByTestId("seed").textContent).toBe("release token");
    expect(screen.getByTestId("location").textContent).toBe("");
  });

  it("fires again when the same hit is picked a second time", () => {
    renderAt("/tasks/t1");
    expect(screen.getByTestId("seed").textContent).toBe("none");

    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByTestId("seed").textContent).toBe("release token");

    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByTestId("seed").textContent).toBe("release token|release token");
  });

  it("leaves the words for the pane that is in front", () => {
    render(
      <MemoryRouter initialEntries={["/tasks/t1?find=hidden%20pane"]}>
        <Probe active={false} />
        <LocationProbe />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("seed").textContent).toBe("none");
    expect(screen.getByTestId("location").textContent).toBe("?find=hidden%20pane");
  });
});
