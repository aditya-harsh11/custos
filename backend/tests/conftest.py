import sys
from pathlib import Path

import pytest

# Make `app` importable when pytest runs from backend/.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


@pytest.fixture(autouse=True)
def _mock_model(monkeypatch):
    """Tests never call the real model."""
    monkeypatch.setenv("MODEL_PROVIDER", "mock")
