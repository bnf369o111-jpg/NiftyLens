from app.config import Settings


def url(database_url: str) -> str:
    return Settings(database_url=database_url).sqlalchemy_url


def test_drops_prisma_schema_param():
    assert url("postgresql://u:p@db:5432/n?schema=public") == "postgresql+psycopg://u:p@db:5432/n"


def test_keeps_cloud_sql_socket_host():
    got = url("postgresql://u:p@localhost/n?host=/cloudsql/proj:asia-south1:db&schema=public")
    assert got == "postgresql+psycopg://u:p@localhost/n?host=%2Fcloudsql%2Fproj%3Aasia-south1%3Adb"


def test_postgres_scheme_alias():
    assert url("postgres://u:p@h/n") == "postgresql+psycopg://u:p@h/n"
