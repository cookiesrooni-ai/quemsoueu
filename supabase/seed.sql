-- =====================================================================
-- Semente: 12 categorias iniciais + personagens de partida.
-- Os personagens da semente entram no modo SURPRESA (hidden = true): o host
-- vê apenas a contagem, não os nomes. Use "Revelar" na biblioteca se quiser vê-los.
-- Pode ser executado mais de uma vez (idempotente).
-- =====================================================================
insert into public.categories (name, name_norm, ai_hint) values
  ('Esportes', '', 'Atletas e personalidades esportivas de várias modalidades (exceto futebol), brasileiros e internacionais.'),
  ('Futebol', '', 'Jogadores, técnicos e personalidades do futebol, brasileiros e internacionais, de várias épocas.'),
  ('Filmes', '', 'Personagens de filmes famosos e também atores e figuras conhecidas do cinema.'),
  ('Séries', '', 'Personagens de séries de TV e streaming e atores de séries.'),
  ('Desenhos', '', 'Personagens de desenhos animados, animações e quadrinhos infantis.'),
  ('Animes', '', 'Personagens de animes e mangás conhecidos.'),
  ('Música', '', 'Cantores, músicos, bandas e integrantes de bandas, brasileiros e internacionais.'),
  ('Celebridades', '', 'Celebridades, apresentadores de TV, atores, modelos e personalidades públicas.'),
  ('Internet e memes', '', 'Influenciadores, youtubers, streamers e personagens de memes conhecidos.'),
  ('Games', '', 'Personagens de videogames.'),
  ('Personagens históricos', '', 'Figuras históricas do Brasil e do mundo, de diferentes épocas.'),
  ('Aleatório', '', 'Mistura de personagens e personalidades conhecidas de qualquer tema.')
on conflict (name_norm) do nothing;

with data(cat, names) as (values
  ('Esportes', array['Ayrton Senna','Usain Bolt','Michael Jordan','Serena Williams','Gustavo Kuerten','Rebeca Andrade','Michael Phelps','Roger Federer','Rafael Nadal','LeBron James','Muhammad Ali','Mike Tyson','Oscar Schmidt','Hortência','Rayssa Leal','Gabriel Medina','Daiane dos Santos','Nelson Piquet','Lewis Hamilton','Simone Biles','Tiger Woods','Anderson Silva','Novak Djokovic','Bernardinho']),
  ('Futebol', array['Pelé','Diego Maradona','Lionel Messi','Cristiano Ronaldo','Neymar','Ronaldo Fenômeno','Ronaldinho Gaúcho','Zico','Romário','Marta','Kaká','Garrincha','Zinedine Zidane','Johan Cruyff','Kylian Mbappé','Vinícius Júnior','Rivaldo','Cafu','Roberto Carlos','Sócrates','Tite','Luiz Felipe Scolari','José Mourinho','Pep Guardiola','Galvão Bueno']),
  ('Filmes', array['Harry Potter','Darth Vader','Indiana Jones','Forrest Gump','Jack Sparrow','Homem de Ferro','Coringa','Rocky Balboa','Exterminador do Futuro','James Bond','Hermione Granger','Gandalf','Shrek','Barbie','Neo','Vito Corleone','Capitão Nascimento','Zé Pequeno','Marty McFly','Leonardo DiCaprio','Fernanda Montenegro','Wagner Moura','Tom Hanks','Meryl Streep']),
  ('Séries', array['Walter White','Jon Snow','Daenerys Targaryen','Sheldon Cooper','Michael Scott','Eleven','Ross Geller','Rachel Green','Chandler Bing','Tyrion Lannister','Dexter Morgan','Gregory House','Tony Soprano','Wandinha','Homer Simpson','Professor (La Casa de Papel)','Lucifer Morningstar','Ted Mosby','Barney Stinson','Chaves','Seu Madruga','Kiko','Dona Florinda','Rick Grimes']),
  ('Desenhos', array['Mickey Mouse','Pato Donald','Bob Esponja','Patrick Estrela','Pernalonga','Pica-Pau','Scooby-Doo','Tom','Jerry','Mônica','Cebolinha','Cascão','Magali','Pinky','Cérebro','Johnny Bravo','Fred Flintstone','Dora Aventureira','Peppa Pig','Pikachu','Popeye','Pantera Cor-de-Rosa','Garfield','Snoopy','Charlie Brown']),
  ('Animes', array['Goku','Vegeta','Naruto Uzumaki','Sasuke Uchiha','Monkey D. Luffy','Roronoa Zoro','Ash Ketchum','Seiya de Pégaso','Sailor Moon','Light Yagami','L','Eren Yeager','Levi Ackerman','Tanjiro Kamado','Edward Elric','Saitama','Gon Freecss','Kakashi Hatake','Itachi Uchiha','Totoro','Doraemon','Yusuke Urameshi','Shinji Ikari','Kenshin Himura']),
  ('Música', array['Michael Jackson','Madonna','Freddie Mercury','Elvis Presley','Beyoncé','Taylor Swift','Anitta','Ivete Sangalo','Roberto Carlos','Caetano Veloso','Gilberto Gil','Elis Regina','Tim Maia','Rita Lee','Cazuza','Renato Russo','Raul Seixas','Marília Mendonça','Luan Santana','Lady Gaga','John Lennon','Paul McCartney','Bob Marley','Xuxa','Pabllo Vittar','Ludmilla']),
  ('Celebridades', array['Silvio Santos','Faustão','Ana Maria Braga','Luciano Huck','Angélica','Hebe Camargo','Gisele Bündchen','Oprah Winfrey','Kim Kardashian','Jô Soares','Chacrinha','Ratinho','Datena','Marcos Mion','Tatá Werneck','Paulo Gustavo','Fátima Bernardes','William Bonner','Sabrina Sato','Elon Musk','Bill Gates','Mark Zuckerberg','Steve Jobs','Pelé']),
  ('Internet e memes', array['Casimiro','Felipe Neto','Whindersson Nunes','Luccas Neto','Nazaré Confusa','Gretchen','Inês Brasil','Carlinhos Maia','Gil do Vigor','Juliette','Pewdiepie','MrBeast','Rick Astley','Doge','Grumpy Cat','Chloe','Nyan Cat','Gaules','Alanzoka','Jovem Nerd','Bettina','Choquei','Galo Cego','Ronaldinho Soccer']),
  ('Games', array['Mario','Luigi','Princesa Peach','Bowser','Link','Zelda','Sonic','Pac-Man','Lara Croft','Kratos','Master Chief','Steve (Minecraft)','Creeper','Solid Snake','Cloud Strife','Ryu','Chun-Li','Sub-Zero','Scorpion','Donkey Kong','Kirby','Samus Aran','Geralt de Rívia','Crash Bandicoot','Pikachu']),
  ('Personagens históricos', array['Dom Pedro I','Dom Pedro II','Princesa Isabel','Tiradentes','Zumbi dos Palmares','Getúlio Vargas','Santos Dumont','Juscelino Kubitschek','Napoleão Bonaparte','Cleópatra','Júlio César','Albert Einstein','Leonardo da Vinci','Isaac Newton','Galileu Galilei','Marie Curie','Abraham Lincoln','Martin Luther King','Nelson Mandela','Mahatma Gandhi','Joana d''Arc','Pedro Álvares Cabral','Cristóvão Colombo','Chico Mendes','Anita Garibaldi']),
  ('Aleatório', array['Papai Noel','Coelhinho da Páscoa','Saci-Pererê','Curupira','Iara','Mula sem Cabeça','Cinderela','Branca de Neve','Chapeuzinho Vermelho','Lobo Mau','Pinóquio','Peter Pan','Sherlock Holmes','Drácula','Frankenstein','Robin Hood','Super-Homem','Batman','Mulher-Maravilha','Homem-Aranha','Mona Lisa','Fada do Dente','Sítio do Picapau Amarelo: Emília','Visconde de Sabugosa'])
)
insert into public.characters (category_id, name, name_norm, source, hidden)
select c.id, n, '', 'seed', true
from data d
join public.categories c on c.name = d.cat
cross join lateral unnest(d.names) as n
on conflict (category_id, name_norm) do nothing;
